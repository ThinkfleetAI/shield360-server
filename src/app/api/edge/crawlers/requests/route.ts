import getMessage from "@/constants/messages";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { crawlerRequestsQuery, parseCrawlerDrill, parseCrawlerRequests } from "@/lib/platform/edge/crawler-traffic";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";

export const dynamic = "force-dynamic";

// SHIELD: crawler handling — GET /api/edge/crawlers/requests: the raw requests
// behind a "Who's crawling you" number (?name=&state=&category=&blocked=&window=),
// newest first, 200 at most, each with its trace. collector.read.

async function GETHandler(request: Request) {
	const m = getMessage();
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	const parsed = parseCrawlerDrill(new URL(request.url).searchParams);
	if (!parsed.ok) return Response.json({ err: m.MALFORMED_INPUTS, field: parsed.field }, { status: 400 });
	const { traceReadScope, queryScopedTracesSql } = await import("@/lib/platform/traces/clickhouse-read");
	const scope = await traceReadScope(session.databaseConfigId);
	const { sql, params } = crawlerRequestsQuery(scope.table, new Date(), parsed.window, parsed.drill);
	const { data, err } = await queryScopedTracesSql(sql, scope, session.databaseConfigId, { query_params: params, clickhouse_settings: { max_execution_time: 15 } });
	if (err) return Response.json({ err: m.CRAWL_TRAFFIC_FAILED }, { status: 502 });
	return Response.json({ window: parsed.window, rows: parseCrawlerRequests((Array.isArray(data) ? data : []) as Record<string, unknown>[]) });
}

export const GET = withCurrentOrganisationPermission("collector.read", GETHandler);
