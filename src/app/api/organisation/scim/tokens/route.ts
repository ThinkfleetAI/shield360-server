import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { listScimTokens, rotateScimToken } from "@/lib/scim/tokens";
import { NO_STORE, identityCaller } from "@/lib/sso/admin";

export const dynamic = "force-dynamic";

// SHIELD: Organisation → Security — SCIM tokens.
//
// GET  /api/organisation/scim/tokens   the tokens' hints and dates, never the tokens
// POST /api/organisation/scim/tokens   a new token (shown once); revokes the others
//
// The token is in this one response and nowhere else: only its hash is
// stored, and the audit record carries its id.

async function GETHandler(request: Request) {
	const c = await identityCaller(request, false);
	if ("denied" in c) return c.denied;
	return Response.json({ data: { tokens: await listScimTokens(c.caller.organisationId) } }, { headers: NO_STORE });
}

async function POSTHandler(request: Request) {
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const c = await identityCaller(request, true);
	if ("denied" in c) return c.denied;
	const { id, token, revoked } = await rotateScimToken(c.caller.organisationId, c.caller.userId);
	await recordAuditEvent({
		action: "organisation.scim.token.create",
		category: "change",
		targetType: "scim_token",
		targetId: id,
		metadata: { revokedTokens: revoked },
	});
	return Response.json({ data: { id, token, revoked } }, { status: 201, headers: NO_STORE });
}

export const GET = withRouteAccess("organisation.read", GETHandler, { organisationWide: true });
// SHIELD: Settings by subscription — needs the plan that includes SSO; listing and revoking tokens do not.
export const POST = withRouteAccess("organisation.members", POSTHandler, { organisationWide: true, feature: "single_sign_on" });
