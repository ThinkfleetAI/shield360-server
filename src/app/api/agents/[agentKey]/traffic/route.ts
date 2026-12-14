import { getAgent } from "@/lib/platform/agents";
import { resolveAggregateGraphClickHouseId } from "@/lib/platform/agents/aggregate-graph";
import { isValidAgentKey } from "@/lib/platform/agents/node-detail";
import { agentsLogger } from "@/lib/platform/agents/logger";
import { getAgentTraffic } from "@/lib/platform/traffic/agent-traffic";
import { parseTrafficWindow } from "@/lib/platform/traffic/window";
import getMessage from "@/constants/messages";
import { withCacheHeaders } from "../../_cache";
import { withRouteAccess } from "@/lib/access/route-access";

/**
 * GET /api/agents/[agentKey]/traffic?start=...&end=...
 *
 * Everything one agent reached in a window: the models, tools, databases,
 * hosts and agents behind its spans, with counts, timings and spend, plus a
 * timeline for the scrubber. Scoped to the agent's service and environment
 * in the caller's database, read the same way as its call graph.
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
	const window = parseTrafficWindow(new URL(request.url).searchParams);
	if (!window.ok) return Response.json({ err: window.error }, { status: 400 });

	const agent = await getAgent({ agentKey });
	if (!agent) return Response.json({ err: m.TRAFFIC_ERROR_AGENT_NOT_FOUND }, { status: 404 });

	const scope = { serviceName: agent.service_name, environment: agent.environment };
	try {
		const dbConfigId = await resolveAggregateGraphClickHouseId(scope);
		const traffic = await getAgentTraffic(scope, window.value, dbConfigId);
		return withCacheHeaders({ data: { agent: { agentKey, name: agent.service_name }, traffic } }, "list");
	} catch (err) {
		agentsLogger.error("traffic_failed", { err });
		return Response.json({ err: m.TRAFFIC_ERROR_LOAD_FAILED }, { status: 500 });
	}
}

export const GET = withRouteAccess("observability.read", GETHandler, { requireDbConfig: true });
