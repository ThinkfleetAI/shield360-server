import { withAudit } from "@/lib/audit/route";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { createResource, listResources } from "@/lib/platform/agent-gateway/resources";
import { adminContext, gatewayError } from "../shared";

export const dynamic = "force-dynamic";

// GET  /api/agent-access/mcp-services — registered MCP services and their tools.
// POST /api/agent-access/mcp-services — register one; its tools are read at once.

async function GETHandler(request: Request) {
	const ctx = await adminContext(request);
	if (ctx.denied) return ctx.denied;
	return Response.json({ data: await listResources(ctx.tenantId, ctx.userId) });
}

async function POSTHandler(request: Request) {
	const ctx = await adminContext(request);
	if (ctx.denied) return ctx.denied;
	try {
		const body = await request.json().catch(() => ({}));
		return Response.json({ data: await createResource(ctx.tenantId, ctx.userId, body) });
	} catch (error) {
		return gatewayError(error);
	}
}

export const GET = withCurrentOrganisationPermission("agent_access:read", GETHandler);
export const POST = withAudit(withCurrentOrganisationPermission("agent_access:write", POSTHandler));
