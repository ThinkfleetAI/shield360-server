import { withAudit } from "@/lib/audit/route";
import { withRouteAccess } from "@/lib/access/route-access";
import { createWorkspace, listWorkspaces } from "@/lib/platform/agent-gateway/workspaces";
import { adminContext, gatewayError, readJsonObject } from "../shared";

export const dynamic = "force-dynamic";

// SHIELD: gateway workspaces.
// GET  /api/agent-access/workspaces — the tenant's workspaces.
// POST /api/agent-access/workspaces — create one.

async function GETHandler(request: Request) {
	const ctx = await adminContext(request);
	if (ctx.denied) return ctx.denied;
	return Response.json({ data: await listWorkspaces(ctx.tenantId) });
}

async function POSTHandler(request: Request) {
	const ctx = await adminContext(request);
	if (ctx.denied) return ctx.denied;
	const body = await readJsonObject(request);
	if (body.invalid) return body.invalid;
	try {
		return Response.json({ data: await createWorkspace(ctx.tenantId, ctx.userId, body.value) });
	} catch (error) {
		return gatewayError(error);
	}
}

export const GET = withRouteAccess("agent_access.read", GETHandler);
export const POST = withAudit(withRouteAccess("agent_access.write", POSTHandler));
