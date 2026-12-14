import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { usesBase316 } from "@/lib/base316/config";
import { claimPurchase } from "@/lib/base316/marketplace/claim";
import { cookieAttributes, cookieValue, isMarketplaceProvider, MARKETPLACE_COOKIE, openPurchase } from "@/lib/base316/marketplace/landing";

export const dynamic = "force-dynamic";

// SHIELD: cloud marketplaces — POST /api/marketplace/{aws|azure|gcp}/claim.
// Attaches the purchase the buyer landed with (the sealed cookie the landing
// route set) to the current organization, through Base316. Needs
// billing.manage on the organization role. The free plan is replaced by the
// purchase; a paid subscription is never ended here (409, cancel it first).
// Then, when the caller may also make Edge credentials (collector.manage in
// the current environment), one Edge enrollment token is made and shown once,
// for the cloud's secret store. The purchase token is never logged or audited.

const NO_STORE = { "Cache-Control": "private, no-store" };
const ENROLLMENT_DAYS = 7;

async function POSTHandler(request: Request, context: { params: Promise<{ provider: string }> }) {
	const m = getMessage();
	if (!usesBase316()) return Response.json({ err: m.MARKETPLACE_UNAVAILABLE }, { status: 404, headers: NO_STORE });
	const { provider } = await context.params;
	if (!isMarketplaceProvider(provider)) return Response.json({ err: m.MARKETPLACE_UNKNOWN }, { status: 404, headers: NO_STORE });
	// The body is optional, but must be JSON when sent.
	const text = await request.text();
	if (text.length > 1024) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 413, headers: NO_STORE });
	if (text.trim()) {
		try {
			const body = JSON.parse(text);
			if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("shape");
		} catch {
			return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400, headers: NO_STORE });
		}
	}
	const token = await openPurchase(cookieValue(request.headers.get("cookie"), MARKETPLACE_COOKIE), provider);
	if (!token) return Response.json({ err: m.MARKETPLACE_NO_PURCHASE, reason: "no_purchase" }, { status: 409, headers: NO_STORE });

	const { getCurrentOrganisation } = await import("@/lib/organisation");
	const organisation = await getCurrentOrganisation().catch(() => null);
	if (!organisation) return Response.json({ err: m.UNAUTHORIZED_USER }, { status: 401, headers: NO_STORE });
	const { planSnapshot } = await import("@/lib/base316/plan-record");
	const snapshot = await planSnapshot(organisation.id).catch(() => null);
	const free = !snapshot || snapshot.effectivePlan === "personal";

	const outcome = await claimPurchase(organisation.id, provider, token, free);
	if (!outcome.ok) {
		await recordAuditEvent({ action: "billing.marketplace.claim", targetType: "organisation", targetId: organisation.id, metadata: { provider, reason: outcome.reason, outcome: "error" } }).catch(() => undefined);
		return Response.json({ err: m.MARKETPLACE_CLAIM_REFUSED[outcome.reason], reason: outcome.reason }, { status: outcome.httpStatus, headers: NO_STORE });
	}
	const { invalidatePlanCache, syncPlanFromBase316 } = await import("@/lib/base316/plan-record");
	invalidatePlanCache(organisation.id);
	await syncPlanFromBase316(organisation.id).catch(() => null);

	// Edge credentials only for someone who may make them, in their current environment.
	let enrollment: { token: string; expiresAt: string } | null = null;
	const { requireRouteAccess } = await import("@/lib/access/route-access");
	if (!(await requireRouteAccess("collector.manage", request))) {
		const { requireCollectorSession } = await import("@/lib/platform/collector/session");
		const [denied, session] = await requireCollectorSession();
		const { isDatabaseConfigReadOnly } = await import("@/lib/offboarding/lifecycle");
		if (!denied && session && !(await isDatabaseConfigReadOnly(session.databaseConfigId))) {
			const { createEdgeToken } = await import("@/lib/platform/edge/store");
			const expiresAt = new Date(Date.now() + ENROLLMENT_DAYS * 86_400_000);
			const made = await createEdgeToken({ databaseConfigId: session.databaseConfigId, userId: session.userId, name: m.MARKETPLACE_TOKEN_NAME(provider), expiresAt });
			enrollment = { token: made.token, expiresAt: expiresAt.toISOString() };
		}
	}
	await recordAuditEvent({ action: "billing.marketplace.claim", targetType: "organisation", targetId: organisation.id, metadata: { provider, status: outcome.status, replacedFree: free, enrollmentToken: Boolean(enrollment) } }).catch(() => undefined);
	const secure = new URL(request.url).protocol === "https:" || request.headers.get("x-forwarded-proto") === "https";
	return Response.json(
		{ status: outcome.status, billedThrough: outcome.billedThrough, enrollment },
		// Spent: the cookie goes.
		{ headers: { ...NO_STORE, "Set-Cookie": `${MARKETPLACE_COOKIE}=; ${cookieAttributes(secure, 0)}` } }
	);
}

export const POST = withAudit(withRouteAccess("billing.manage", POSTHandler, { organisationWide: true }));
