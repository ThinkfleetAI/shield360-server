import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { grantProvider, revokeGrant, updateGrant } from "@/lib/managed/grants";
import { parseGrantChange } from "@/lib/managed/policy";
import { managedCaller, managedFailure, managedRouteId } from "@/lib/managed/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { parseJsonBody } from "@/utils/request-json";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: managed services.
//
// PATCH  /api/managed/grants/[id]
//   { expiresOn?: "yyyy-mm-dd", addStaff?: [email…], removeStaff?: [email…] }
//   — extend or shorten the grant, name more of the provider's staff or take
//   people off it. A revoked grant cannot be changed.
//   SHIELD: managed tiers — also { tier?, responseTargets? (null: the tier's) }.
// DELETE /api/managed/grants/[id]
//   Revoke now: every membership and invitation under the grant goes.

type Context = { params?: Record<string, string> | Promise<Record<string, string>> };

async function PATCHHandler(request: Request, context: Context) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const id = await managedRouteId(context);
	if (!id) return Response.json({ err: m.MANAGED_GRANT_NOT_FOUND }, { status: 404 });
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [denied, caller] = await managedCaller(request);
	if (denied) return denied;
	try {
		const provider = await grantProvider(caller.organisationId, id);
		if (!provider) return Response.json({ err: m.MANAGED_GRANT_NOT_FOUND }, { status: 404 });
		const [parseErr, change] = parseGrantChange(parsed.data, provider);
		if (parseErr || !change) return Response.json({ err: parseErr }, { status: 400 });
		const result = await updateGrant(caller.organisationId, id, caller.userId, change);
		await recordAuditEvent({
			action: "managed.grant.update",
			category: "change",
			targetType: "provider_grant",
			targetId: result.id,
			metadata: {
				provider: result.providerKey,
				expiresAt: result.expiresAt,
				added: change.addStaff.length,
				removed: change.removeStaff.length,
				// SHIELD: managed tiers.
				...(change.tier ? { tier: change.tier } : {}),
				...(change.responseTargets !== undefined ? { targets: change.responseTargets ? "set" : "defaults" } : {}),
			},
		});
		return Response.json({ data: result });
	} catch (err) {
		return managedFailure(err, "Provider grant could not be changed");
	}
}

async function DELETEHandler(request: Request, context: Context) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const id = await managedRouteId(context);
	if (!id) return Response.json({ err: m.MANAGED_GRANT_NOT_FOUND }, { status: 404 });
	const [denied, caller] = await managedCaller(request);
	if (denied) return denied;
	try {
		const result = await revokeGrant(caller.organisationId, id, caller.userId);
		await recordAuditEvent({
			action: "managed.grant.revoke",
			category: "change",
			targetType: "provider_grant",
			targetId: result.id,
			metadata: { removed: result.removed },
		});
		return Response.json({ data: result });
	} catch (err) {
		return managedFailure(err, "Provider grant could not be revoked");
	}
}

// SHIELD: Settings by subscription — changing a grant (it can widen it) needs Enterprise on the
// hosted SaaS; revoking it (DELETE) never does.
export const PATCH = withResolvedParams(withRouteAccess("managed_service.manage", PATCHHandler, { organisationWide: true, feature: "managed_service" }));
export const DELETE = withResolvedParams(withRouteAccess("managed_service.manage", DELETEHandler, { organisationWide: true }));
