import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { revokeScimToken } from "@/lib/scim/tokens";
import { NO_STORE, identityCaller } from "@/lib/sso/admin";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: Organisation → Security — revoke a SCIM token of this organisation.
//
// DELETE /api/organisation/scim/tokens/{id}

const ID = /^[A-Za-z0-9_-]{1,64}$/;

async function DELETEHandler(request: Request, { params }: { params: { id: string } }) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const c = await identityCaller(request, true);
	if ("denied" in c) return c.denied;
	if (!ID.test(params.id)) return Response.json({ err: m.SCIM_TOKEN_NOT_FOUND }, { status: 400 });
	const revoked = await revokeScimToken(c.caller.organisationId, params.id);
	if (!revoked) return Response.json({ err: m.SCIM_TOKEN_NOT_FOUND }, { status: 404 });
	await recordAuditEvent({ action: "organisation.scim.token.revoke", category: "change", targetType: "scim_token", targetId: params.id });
	return Response.json({ data: { id: params.id } }, { headers: NO_STORE });
}

export const DELETE = withResolvedParams(withRouteAccess("organisation.members", DELETEHandler, { organisationWide: true }));
