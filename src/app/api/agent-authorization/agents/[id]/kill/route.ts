import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { withLicensedChange } from "@/lib/licensing/enforcement";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { killAgent, reinstateAgent } from "@/lib/platform/agent-authorization/profiles";
import { ID, NO_STORE, authzError, authzRouteContext } from "@/lib/platform/agent-authorization/route-context";
import { parseJsonBody } from "@/utils/request-json";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: agent authorization — the kill switch.
//
// POST   /api/agent-authorization/agents/:id/kill   { reason }
//        revokes the agent's token, every tool grant, every data
//        authorization and every elevation at once (profiles.ts killAgent).
// DELETE /api/agent-authorization/agents/:id/kill
//        clears the switch; nothing comes back by itself.

type Context = { params: { id: string } };

async function POSTHandler(request: Request, { params }: Context) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	if (!ID.test(params.id)) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	const parsed = await parseJsonBody<{ reason?: unknown }>(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const ctx = await authzRouteContext(request);
	if (ctx.denied) return ctx.denied;
	try {
		const reason = typeof parsed.data?.reason === "string" ? parsed.data.reason : "";
		const result = await killAgent(ctx.tenantId, params.id, ctx.userId, reason);
		await recordAuditEvent({
			action: "agent_authorization.kill",
			category: "change",
			targetType: "agent_identity",
			targetId: params.id,
			metadata: { tenantId: ctx.tenantId, grants: result.revoked.grants, dataAuthorizations: result.revoked.dataAuthorizations, mandates: result.revoked.mandates, modelKeys: result.revoked.modelKeys },
		});
		return Response.json({ data: result }, { headers: NO_STORE });
	} catch (error) {
		return authzError(error);
	}
}

async function DELETEHandler(request: Request, { params }: Context) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	if (!ID.test(params.id)) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	const ctx = await authzRouteContext(request);
	if (ctx.denied) return ctx.denied;
	try {
		const cleared = await reinstateAgent(ctx.tenantId, params.id, ctx.userId);
		if (cleared) await recordAuditEvent({ action: "agent_authorization.reinstate", category: "change", targetType: "agent_identity", targetId: params.id, metadata: { tenantId: ctx.tenantId } });
		return Response.json({ data: { id: params.id, cleared } }, { headers: NO_STORE });
	} catch (error) {
		return authzError(error);
	}
}

export const POST = withResolvedParams(withLicensedChange(withRouteAccess("agent_authorization.manage", POSTHandler, { requireDbConfig: true })));
export const DELETE = withResolvedParams(withLicensedChange(withRouteAccess("agent_authorization.manage", DELETEHandler, { requireDbConfig: true })));
