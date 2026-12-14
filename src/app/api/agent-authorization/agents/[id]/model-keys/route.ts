import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { withLicensedChange } from "@/lib/licensing/enforcement";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { ID, NO_STORE, authzRouteContext } from "@/lib/platform/agent-authorization/route-context";
import { createModelKey, listModelKeys } from "@/lib/platform/agent-keys/keys";
import { modelKeyError } from "@/lib/platform/agent-keys/route";
import { parseJsonBody } from "@/utils/request-json";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: agent model keys (lib/platform/agent-keys/keys.ts).
// GET  /api/agent-authorization/agents/:id/model-keys  the agent's keys (never the key itself)
// POST /api/agent-authorization/agents/:id/model-keys  { name, vendors?, models?, modelMap?,
//      budgetUsd?, budgetPeriod?, requestsPerMinute?, expiresAt? } → the key, shown once.

type Context = { params: { id: string } };

async function GETHandler(request: Request, { params }: Context) {
	const m = getMessage();
	if (!ID.test(params.id)) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	const ctx = await authzRouteContext(request);
	if (ctx.denied) return ctx.denied;
	try {
		return Response.json({ data: { keys: await listModelKeys(ctx.tenantId, params.id), canManage: ctx.canManage } }, { headers: NO_STORE });
	} catch (error) {
		return modelKeyError(error);
	}
}

async function POSTHandler(request: Request, { params }: Context) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	if (!ID.test(params.id)) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	const parsed = await parseJsonBody<unknown>(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const ctx = await authzRouteContext(request);
	if (ctx.denied) return ctx.denied;
	try {
		const { key, secret } = await createModelKey(ctx.tenantId, params.id, ctx.userId, parsed.data);
		await recordAuditEvent({
			action: "agent_model_key.create",
			category: "change",
			targetType: "agent_model_key",
			targetId: key.id,
			metadata: { tenantId: ctx.tenantId, agentId: params.id, name: key.name, vendors: key.vendors, models: key.models, budgetUsd: key.budgetUsd, requestsPerMinute: key.requestsPerMinute },
		});
		return Response.json({ data: { key, secret } }, { status: 201, headers: NO_STORE });
	} catch (error) {
		return modelKeyError(error);
	}
}

export const GET = withResolvedParams(withRouteAccess("agent_authorization.read", GETHandler, { requireDbConfig: true }));
export const POST = withResolvedParams(withLicensedChange(withRouteAccess("agent_authorization.manage", POSTHandler, { requireDbConfig: true })));
