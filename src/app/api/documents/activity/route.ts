import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { recentToolCalls } from "@/lib/platform/agent-gateway/audit";
import { adminContext } from "../../agent-access/shared";

export const dynamic = "force-dynamic";

// GET /api/documents/activity?agentId= — recent document reads, searches and
// refusals, including documents read through a context link.

async function GETHandler(request: Request) {
	const ctx = await adminContext(request);
	if (ctx.denied) return ctx.denied;
	const agentId = new URL(request.url).searchParams.get("agentId") || undefined;
	return Response.json({ data: await recentToolCalls(ctx.tenantId, agentId, 200, { documentsOnly: true }) });
}

export const GET = withCurrentOrganisationPermission("agent_access:read", GETHandler);
