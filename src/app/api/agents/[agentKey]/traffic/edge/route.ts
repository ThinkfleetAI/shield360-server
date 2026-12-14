import { getAgent } from "@/lib/platform/agents";
import { resolveAggregateGraphClickHouseId } from "@/lib/platform/agents/aggregate-graph";
import { isValidAgentKey } from "@/lib/platform/agents/node-detail";
import { agentsLogger } from "@/lib/platform/agents/logger";
import { getTrafficEdge } from "@/lib/platform/traffic/agent-traffic";
import { parseTrafficEdgeInput } from "@/lib/platform/traffic/window";
import getMessage from "@/constants/messages";
import { withCacheHeaders } from "../../../_cache";
import { withRouteAccess } from "@/lib/access/route-access";

/**
 * GET /api/agents/[agentKey]/traffic/edge?kind=...&target=...&start=...&end=...
 *
 * One spoke of the traffic map, opened: its counts, timings and spend, the
 * span names that produced it, and the most recent spans to open in the trace
 * view. Scoped exactly like the map itself.
 */
async function GETHandler(
	request: Request,
	{ params }: { params: Promise<{ agentKey: string }> }
) {
	const m = getMessage();
	const { agentKey } = await params;
	if (!isValidAgentKey(agentKey)) {
		return Response.json({ err: m.TRAFFIC_ERROR_INVALID_AGENT }, { status: 400 });
	}
	const parsed = parseTrafficEdgeInput(new URL(request.url).searchParams);
	if (!parsed.ok) return Response.json({ err: parsed.error }, { status: 400 });

	const agent = await getAgent({ agentKey });
	if (!agent) return Response.json({ err: m.TRAFFIC_ERROR_AGENT_NOT_FOUND }, { status: 404 });

	const scope = { serviceName: agent.service_name, environment: agent.environment };
	try {
		const dbConfigId = await resolveAggregateGraphClickHouseId(scope);
		const edge = await getTrafficEdge(parsed.value, scope, dbConfigId);
		return withCacheHeaders({ data: edge }, "list");
	} catch (err) {
		agentsLogger.error("traffic_edge_failed", { err });
		return Response.json({ err: m.TRAFFIC_ERROR_LOAD_FAILED }, { status: 500 });
	}
}

export const GET = withRouteAccess("observability.read", GETHandler, { requireDbConfig: true });
