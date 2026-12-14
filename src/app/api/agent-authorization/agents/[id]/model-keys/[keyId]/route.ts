import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { withLicensedChange } from "@/lib/licensing/enforcement";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { ID, NO_STORE, authzRouteContext } from "@/lib/platform/agent-authorization/route-context";
import { revokeModelKey, updateModelKey } from "@/lib/platform/agent-keys/keys";
import { modelKeyError } from "@/lib/platform/agent-keys/route";
import { parseJsonBody } from "@/utils/request-json";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: agent model keys (lib/platform/agent-keys/keys.ts).
// PATCH  /api/agent-authorization/agents/:id/model-keys/:keyId  change a key's limits
// DELETE /api/agent-authorization/agents/:id/model-keys/:keyId  { reason? } revoke it for good

type Context = { params: { id: string; keyId: string } };

async function PATCHHandler(request: Request, { params }: Context) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	if (!ID.test(params.id) || !ID.test(params.keyId)) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	const parsed = await parseJsonBody<unknown>(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const ctx = await authzRouteContext(request);
	if (ctx.denied) return ctx.denied;
	try {
		const key = await updateModelKey(ctx.tenantId, params.id, params.keyId, parsed.data);
		await recordAuditEvent({
			action: "agent_model_key.update",
			category: "change",
			targetType: "agent_model_key",
			targetId: key.id,
			metadata: { tenantId: ctx.tenantId, agentId: params.id, vendors: key.vendors, models: key.models, budgetUsd: key.budgetUsd, requestsPerMinute: key.requestsPerMinute, expiresAt: key.expiresAt },
		});
		return Response.json({ data: { key } }, { headers: NO_STORE });
	} catch (error) {
		return modelKeyError(error);
	}
}

async function DELETEHandler(request: Request, { params }: Context) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	if (!ID.test(params.id) || !ID.test(params.keyId)) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	let reason = "";
	const text = await request.text().catch(() => "");
	if (text.trim()) {
		try {
			const body = JSON.parse(text) as { reason?: unknown };
			reason = typeof body?.reason === "string" ? body.reason : "";
		} catch {
			return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
		}
	}
	const ctx = await authzRouteContext(request);
	if (ctx.denied) return ctx.denied;
	try {
		const key = await revokeModelKey(ctx.tenantId, params.id, params.keyId, ctx.userId, reason);
		await recordAuditEvent({ action: "agent_model_key.revoke", category: "change", targetType: "agent_model_key", targetId: key.id, metadata: { tenantId: ctx.tenantId, agentId: params.id } });
		return Response.json({ data: { key } }, { headers: NO_STORE });
	} catch (error) {
		return modelKeyError(error);
	}
}

export const PATCH = withResolvedParams(withLicensedChange(withRouteAccess("agent_authorization.manage", PATCHHandler, { requireDbConfig: true })));
export const DELETE = withResolvedParams(withLicensedChange(withRouteAccess("agent_authorization.manage", DELETEHandler, { requireDbConfig: true })));
