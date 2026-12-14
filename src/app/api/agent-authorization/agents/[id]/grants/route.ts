import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { withLicensedChange } from "@/lib/licensing/enforcement";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { parseScopedGrant, removeGrant, saveScopedGrant } from "@/lib/platform/agent-authorization/profiles";
import { ID, NO_STORE, authzError, authzRouteContext } from "@/lib/platform/agent-authorization/route-context";
import { parseJsonBody } from "@/utils/request-json";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: agent authorization — tool grants with action scopes.
//
// POST   /api/agent-authorization/agents/:id/grants
//        { resourceKind?, resourceId, tools?, allTools?, actions, purpose, expiresAt? }
//        grants (or re-grants) one service: the tools named, or allTools said
//        explicitly (SHIELD: Shield Protect — an empty list allows none), the
//        actions allowed (read, write, delete — at least one), why, and when
//        it lapses. The service must be this environment's.
// DELETE /api/agent-authorization/agents/:id/grants?grantId=

type Context = { params: { id: string } };

async function POSTHandler(request: Request, { params }: Context) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	if (!ID.test(params.id)) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const ctx = await authzRouteContext(request);
	if (ctx.denied) return ctx.denied;
	try {
		const input = parseScopedGrant(parsed.data);
		const grant = await saveScopedGrant(ctx.tenantId, params.id, input, ctx.userId);
		await recordAuditEvent({
			action: "agent_authorization.grant.save",
			category: "change",
			targetType: "agent_grant",
			targetId: grant.id,
			metadata: {
				tenantId: ctx.tenantId,
				agentId: params.id,
				resourceKind: grant.resourceKind,
				resourceId: grant.resourceId,
				tools: grant.tools.length,
				actions: grant.actions.join(","),
				expiresAt: grant.expiresAt ? grant.expiresAt.toISOString() : "",
			},
		});
		return Response.json({ data: { id: grant.id } }, { headers: NO_STORE });
	} catch (error) {
		return authzError(error);
	}
}

async function DELETEHandler(request: Request, { params }: Context) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const grantId = new URL(request.url).searchParams.get("grantId") || "";
	if (!ID.test(params.id) || !ID.test(grantId)) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	const ctx = await authzRouteContext(request);
	if (ctx.denied) return ctx.denied;
	if (!(await removeGrant(ctx.tenantId, params.id, grantId))) return Response.json({ err: m.AGENT_AUTHZ_GRANT_NOT_FOUND }, { status: 404 });
	await recordAuditEvent({ action: "agent_authorization.grant.delete", category: "change", targetType: "agent_grant", targetId: grantId, metadata: { tenantId: ctx.tenantId, agentId: params.id } });
	return Response.json({ data: { id: grantId } }, { headers: NO_STORE });
}

export const POST = withResolvedParams(withLicensedChange(withRouteAccess("agent_authorization.manage", POSTHandler, { requireDbConfig: true })));
export const DELETE = withResolvedParams(withLicensedChange(withRouteAccess("agent_authorization.manage", DELETEHandler, { requireDbConfig: true })));
