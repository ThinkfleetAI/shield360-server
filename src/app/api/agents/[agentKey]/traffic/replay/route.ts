import { getAgent } from "@/lib/platform/agents";
import { resolveAggregateGraphClickHouseId } from "@/lib/platform/agents/aggregate-graph";
import { isValidAgentKey } from "@/lib/platform/agents/node-detail";
import { agentsLogger } from "@/lib/platform/agents/logger";
import { getAgentTrafficReplay } from "@/lib/platform/traffic/agent-traffic";
import { parseTrafficWindow } from "@/lib/platform/traffic/window";
import getMessage from "@/constants/messages";
import { withCacheHeaders } from "../../../_cache";
import { withRouteAccess } from "@/lib/access/route-access";

/**
 * GET /api/agents/[agentKey]/traffic/replay?start=...&end=...
 *
 * The agent's calls in a window, oldest first, for playing its traffic map
 * back. Each call is a time, what it reached and whether it failed — nothing
 * else. Scoped exactly like the map itself.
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
		const replay = await getAgentTrafficReplay(scope, window.value, dbConfigId);
		return withCacheHeaders({ data: replay }, "list");
	} catch (err) {
		agentsLogger.error("traffic_replay_failed", { err });
		return Response.json({ err: m.TRAFFIC_ERROR_LOAD_FAILED }, { status: 500 });
	}
}

export const GET = withRouteAccess("observability.read", GETHandler, { requireDbConfig: true });
