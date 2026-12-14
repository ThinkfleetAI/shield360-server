import { getServerSession } from "next-auth/next";
import { authOptions } from "@/app/auth";
import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { usesBase316 } from "@/lib/base316/config";
import { getPlanRecord } from "@/lib/base316/plan-record";
import { saasTierOf } from "@/lib/base316/plans";
import { PLAN_VERSION_ID, publishedPlanKey, purchasePlan, type PurchaseOutcome } from "@/lib/base316/purchase";
import { getCurrentOrganisation } from "@/lib/organisation";
import { consoleLog } from "@/utils/log";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: plans — POST /api/billing/purchase { planVersionId }: change this
// organisation's plan, or start checkout when it has none
// (lib/base316/purchase.ts). Answers { data: outcome } or { err, code }.
//
// SHIELD: plans (SaaS base + add-ons) — only a `saas_` base tier is bought
// here. Add-ons are Base316 addons on the same subscription, bought and
// resized on /api/billing/addons. The plan version's key is read from
// Base316's public catalogue, never taken from the browser.

/** Refusals that mean the deployment is not set up to sell, not that the buyer did something wrong. */
const SETUP_REFUSALS = new Set(["return_url_not_allowed", "no_payment_account", "checkout_url_unexpected"]);

async function POSTHandler(request: Request) {
	const m = getMessage();
	if (!usesBase316()) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 404 });

	const parsed = await parseJsonBody<{ planVersionId?: unknown }>(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const planVersionId = parsed.data?.planVersionId;
	if (typeof planVersionId !== "string" || !PLAN_VERSION_ID.test(planVersionId)) {
		return Response.json({ err: m.BILLING_PURCHASE_INVALID_PLAN }, { status: 400 });
	}

	const [session, organisation] = await Promise.all([
		getServerSession(authOptions).catch(() => null),
		getCurrentOrganisation().catch(() => null),
	]);
	const token = (session as { base316Token?: string } | null)?.base316Token;
	if (!token) return Response.json({ err: m.BILLING_PURCHASE_SIGN_IN_AGAIN }, { status: 401 });
	// Only the organisation's own Base316 tenant: without one, the person's
	// own (oldest) account would be the one billed (lib/base316/billing-account).
	const record = organisation ? await getPlanRecord(organisation.id).catch(() => null) : null;
	const tenant = record?.base316OrganizationId;
	if (!record || !tenant) return Response.json({ err: m.BILLING_PURCHASE_NO_TENANT }, { status: 409 });

	let outcome: PurchaseOutcome;
	try {
		const key = await publishedPlanKey(planVersionId);
		if (!key || !saasTierOf(key)) {
			// Not something the Billing page sells (the per-computer tiers are no
			// longer offered; add-ons are not plans).
			return Response.json({ err: m.BILLING_PURCHASE_INVALID_PLAN }, { status: 400 });
		}
		outcome = await purchasePlan({ token, tenant, planVersionId });
	} catch (err) {
		consoleLog(`Billing purchase could not reach Base316: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: m.BILLING_PURCHASE_UNAVAILABLE }, { status: 502 });
	}

	if (outcome.status === "refused") {
		if (SETUP_REFUSALS.has(outcome.code)) {
			consoleLog(`Billing purchase refused by Base316 (${outcome.code})${outcome.fix ? `: ${outcome.fix.slice(0, 300)}` : ""}`);
		}
		const err = m.BILLING_PURCHASE_REFUSED[outcome.code] ?? m.BILLING_PURCHASE_REFUSED_OTHER(outcome.code);
		return Response.json({ err, code: outcome.code }, { status: 409 });
	}
	return Response.json({ data: outcome });
}

export const POST = withAudit(withRouteAccess("billing.manage", POSTHandler, { organisationWide: true }));
