import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { withLicensedChange } from "@/lib/licensing/enforcement";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { getAutoStop, setAutoStop } from "@/lib/platform/agent-authorization/auto-stop";
import { ID, NO_STORE, authzError, authzRouteContext } from "@/lib/platform/agent-authorization/route-context";
import { parseJsonBody } from "@/utils/request-json";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: automatic stop (lib/platform/agent-authorization/auto-stop.ts).
// GET /api/agent-authorization/agents/:id/auto-stop  the agent's rules (null: not enrolled)
// PUT /api/agent-authorization/agents/:id/auto-stop  { spendUsd, spendMinutes, refusals }

type Context = { params: { id: string } };

async function GETHandler(request: Request, { params }: Context) {
	const m = getMessage();
	if (!ID.test(params.id)) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	const ctx = await authzRouteContext(request);
	if (ctx.denied) return ctx.denied;
	return Response.json({ data: { settings: await getAutoStop(ctx.tenantId, params.id), canManage: ctx.canManage } }, { headers: NO_STORE });
}

async function PUTHandler(request: Request, { params }: Context) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	if (!ID.test(params.id)) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	const parsed = await parseJsonBody<unknown>(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const ctx = await authzRouteContext(request);
	if (ctx.denied) return ctx.denied;
	try {
		const settings = await setAutoStop(ctx.tenantId, params.id, ctx.userId, parsed.data);
		await recordAuditEvent({ action: "agent_authorization.auto_stop", category: "change", targetType: "agent_identity", targetId: params.id, metadata: { tenantId: ctx.tenantId, ...settings } });
		return Response.json({ data: { settings } }, { headers: NO_STORE });
	} catch (error) {
		return authzError(error);
	}
}

export const GET = withResolvedParams(withRouteAccess("agent_authorization.read", GETHandler, { requireDbConfig: true }));
export const PUT = withResolvedParams(withLicensedChange(withRouteAccess("agent_authorization.manage", PUTHandler, { requireDbConfig: true })));
