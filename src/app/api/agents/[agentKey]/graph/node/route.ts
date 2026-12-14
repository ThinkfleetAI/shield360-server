import { getAgent } from "@/lib/platform/agents";
import { resolveAggregateGraphClickHouseId } from "@/lib/platform/agents/aggregate-graph";
import { getVersionWindow } from "@/lib/platform/agents/version-filter";
import {
	getNodeDetail,
	isValidAgentKey,
	parseNodeDetailInput,
} from "@/lib/platform/agents/node-detail";
import { agentsLogger } from "@/lib/platform/agents/logger";
import getMessage from "@/constants/messages";
import { withCacheHeaders } from "../../../_cache";
import { withRouteAccess } from "@/lib/access/route-access";

/**
 * GET /api/agents/[agentKey]/graph/node?name=...&kind=span|tool&start=...&end=...&versionHash=...
 *
 * Detail for one node of the aggregate call graph. Resolves the agent the
 * same way the graph route does, then scopes every query to that agent's
 * service and environment (and version, when one is given) in the caller's
 * database. Returns names, counts, timings, models, tokens, cost and ids only.
 */
async function GETHandler(
	request: Request,
	{ params }: { params: Promise<{ agentKey: string }> }
) {
	const m = getMessage();
	const { agentKey } = await params;
	if (!isValidAgentKey(agentKey)) {
		return Response.json({ err: m.AGENTS_NODE_ERROR_INVALID_AGENT }, { status: 400 });
	}
	const parsed = parseNodeDetailInput(new URL(request.url).searchParams);
	if (!parsed.ok) {
		return Response.json({ err: parsed.error }, { status: 400 });
	}
	const input = parsed.value;

	const agent = await getAgent({ agentKey });
	if (!agent) {
		return Response.json({ err: m.AGENTS_NODE_ERROR_AGENT_NOT_FOUND }, { status: 404 });
	}
	const versionFilter = input.versionHash
		? await getVersionWindow(agentKey, input.versionHash)
		: null;
	if (input.versionHash && !versionFilter) {
		return Response.json({ err: m.AGENTS_NODE_ERROR_VERSION_NOT_FOUND }, { status: 404 });
	}

	const scope = {
		serviceName: agent.service_name,
		environment: agent.environment,
		versionFilter,
	};
	try {
		const dbConfigId = await resolveAggregateGraphClickHouseId(scope);
		const detail = await getNodeDetail(input, scope, dbConfigId);
		return withCacheHeaders({ data: detail }, "graph");
	} catch (err) {
		agentsLogger.error("node_detail_failed", { err });
		return Response.json({ err: m.AGENTS_NODE_ERROR_LOAD_FAILED }, { status: 500 });
	}
}

export const GET = withRouteAccess("observability.read", GETHandler, { requireDbConfig: true });
