import { withAudit } from "@/lib/audit/route";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { deleteResource, updateResource } from "@/lib/platform/agent-gateway/resources";
import { adminContext, gatewayError } from "../../shared";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// PUT    /api/agent-access/mcp-services/:id — change it (blank credentials keep
//        what was saved); its tools are read again.
// DELETE /api/agent-access/mcp-services/:id — remove it, and every grant to it.

type Context = { params: { id: string } };

async function PUTHandler(request: Request, { params }: Context) {
	const ctx = await adminContext(request);
	if (ctx.denied) return ctx.denied;
	try {
		const body = await request.json().catch(() => ({}));
		return Response.json({ data: await updateResource(ctx.tenantId, params.id, body, ctx.userId) });
	} catch (error) {
		return gatewayError(error);
	}
}

async function DELETEHandler(request: Request, { params }: Context) {
	const ctx = await adminContext(request);
	if (ctx.denied) return ctx.denied;
	return (await deleteResource(ctx.tenantId, params.id))
		? Response.json({ data: { id: params.id } })
		: Response.json({ err: "MCP service not found." }, { status: 404 });
}

export const PUT = withResolvedParams(withAudit(withCurrentOrganisationPermission("agent_access:write", PUTHandler)));
export const DELETE = withResolvedParams(withAudit(withCurrentOrganisationPermission("agent_access:delete", DELETEHandler)));
