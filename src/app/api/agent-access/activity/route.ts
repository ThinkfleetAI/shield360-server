import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { recentToolCalls } from "@/lib/platform/agent-gateway/audit";
import { adminContext } from "../shared";

export const dynamic = "force-dynamic";

// GET /api/agent-access/activity?agentId= — recent tool searches and calls.

async function GETHandler(request: Request) {
	const ctx = await adminContext(request);
	if (ctx.denied) return ctx.denied;
	const agentId = new URL(request.url).searchParams.get("agentId") || undefined;
	return Response.json({ data: await recentToolCalls(ctx.tenantId, agentId) });
}

export const GET = withCurrentOrganisationPermission("agent_access:read", GETHandler);
