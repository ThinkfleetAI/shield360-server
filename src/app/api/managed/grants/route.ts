import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { createGrant, listGrants } from "@/lib/managed/grants";
import { PROVIDER_GRANT_MAX_DAYS, PROVIDER_GRANT_MAX_STAFF, latestGrantExpiry, parseGrantInput } from "@/lib/managed/policy";
import { managedProviders } from "@/lib/managed/providers";
import { managedCaller, managedFailure } from "@/lib/managed/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: managed services.
//
// GET  /api/managed/grants
//   The current organisation's provider grants (active, expired, revoked)
//   with their staff, and the providers one may be given to.
// POST /api/managed/grants
//   { providerKey, expiresOn: "yyyy-mm-dd", staff: [email…] } — let the
//   provider's named staff read alerts, cases, analyst findings, costs and
//   inventory and report findings until the end of that UTC day (at most
//   PROVIDER_GRANT_MAX_DAYS away). Every address must be at the provider's
//   domains. One grant per provider at a time.
//   SHIELD: managed tiers — also { tier?: "watch" | "guard" | "guard_plus",
//   responseTargets?: { critical?: { minutes, businessHours? } | null, … } }.
//
// The organisation is always the caller's current one; both are answered by
// the organisation role alone.

async function GETHandler(request: Request) {
	const [denied, caller] = await managedCaller(request);
	if (denied) return denied;
	try {
		const now = new Date();
		const grants = await listGrants(caller.organisationId, now);
		return Response.json({
			data: {
				grants,
				providers: managedProviders().map((p) => ({ key: p.key, name: p.name, emailDomains: p.emailDomains })),
				maxDays: PROVIDER_GRANT_MAX_DAYS,
				maxStaff: PROVIDER_GRANT_MAX_STAFF,
				latestExpiry: latestGrantExpiry(now).toISOString().slice(0, 10),
			},
		});
	} catch (err) {
		return managedFailure(err, "Provider grants could not be listed");
	}
}

async function POSTHandler(request: Request) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [parseErr, input] = parseGrantInput(parsed.data);
	if (parseErr || !input) return Response.json({ err: parseErr }, { status: 400 });
	const [denied, caller] = await managedCaller(request);
	if (denied) return denied;
	try {
		const result = await createGrant(caller.organisationId, caller.userId, input);
		// The provider, expiry and how many people, not their addresses: the
		// grant id names who, and the audit log outlives the grant.
		await recordAuditEvent({
			action: "managed.grant.create",
			category: "change",
			targetType: "provider_grant",
			targetId: result.id,
			// SHIELD: managed tiers — the tier, and whether targets were set.
			metadata: { provider: result.providerKey, expiresAt: result.expiresAt, staff: result.staff.length, tier: input.tier, targets: !!input.responseTargets },
		});
		return Response.json({ data: result }, { status: 201 });
	} catch (err) {
		return managedFailure(err, "Provider grant could not be created");
	}
}

export const GET = withRouteAccess("managed_service.read", GETHandler, { organisationWide: true });
// SHIELD: Settings by subscription — letting a provider in needs Enterprise on the hosted SaaS;
// seeing and revoking a grant never does.
export const POST = withRouteAccess("managed_service.manage", POSTHandler, { organisationWide: true, feature: "managed_service" });
