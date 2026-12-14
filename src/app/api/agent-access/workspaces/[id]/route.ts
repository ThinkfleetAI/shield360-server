import { withAudit } from "@/lib/audit/route";
import { withRouteAccess } from "@/lib/access/route-access";
import { deleteWorkspace, updateWorkspace } from "@/lib/platform/agent-gateway/workspaces";
import getMessage from "@/constants/messages";
import { adminContext, gatewayError, readJsonObject } from "../../shared";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: gateway workspaces.
// PUT    /api/agent-access/workspaces/:id — change it; fields left out keep their value.
// DELETE /api/agent-access/workspaces/:id — remove it; its endpoint stops answering.

type Context = { params: { id: string } };

async function PUTHandler(request: Request, { params }: Context) {
	const ctx = await adminContext(request);
	if (ctx.denied) return ctx.denied;
	const body = await readJsonObject(request);
	if (body.invalid) return body.invalid;
	try {
		return Response.json({ data: await updateWorkspace(ctx.tenantId, params.id, body.value) });
	} catch (error) {
		return gatewayError(error);
	}
}

async function DELETEHandler(request: Request, { params }: Context) {
	const ctx = await adminContext(request);
	if (ctx.denied) return ctx.denied;
	return (await deleteWorkspace(ctx.tenantId, params.id))
		? Response.json({ data: { id: params.id } })
		: Response.json({ err: getMessage().GATEWAY_WORKSPACE_NOT_FOUND }, { status: 404 });
}

export const PUT = withResolvedParams(withAudit(withRouteAccess("agent_access.write", PUTHandler)));
export const DELETE = withResolvedParams(withAudit(withRouteAccess("agent_access.delete", DELETEHandler)));
