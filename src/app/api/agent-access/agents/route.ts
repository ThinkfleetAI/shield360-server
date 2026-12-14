import { withAudit } from "@/lib/audit/route";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { createAgent, listAgents } from "@/lib/platform/agent-gateway/identity";
import { adminContext, gatewayError } from "../shared";

export const dynamic = "force-dynamic";

// GET  /api/agent-access/agents — this tenant's agents (never their tokens).
// POST /api/agent-access/agents — create one; the token is in this response only.

async function GETHandler(request: Request) {
	const ctx = await adminContext(request);
	if (ctx.denied) return ctx.denied;
	return Response.json({ data: await listAgents(ctx.tenantId) });
}

async function POSTHandler(request: Request) {
	const ctx = await adminContext(request);
	if (ctx.denied) return ctx.denied;
	try {
		const body = await request.json().catch(() => ({}));
		return Response.json({ data: await createAgent(ctx.tenantId, ctx.userId, body) });
	} catch (error) {
		return gatewayError(error);
	}
}

export const GET = withCurrentOrganisationPermission("agent_access:read", GETHandler);
export const POST = withAudit(withCurrentOrganisationPermission("agent_access:write", POSTHandler));
