import getMessage from "@/constants/messages";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { crawlerTrafficQuery, isCrawlerWindow, parseCrawlerTraffic } from "@/lib/platform/edge/crawler-traffic";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";

export const dynamic = "force-dynamic";

// SHIELD: crawler handling — GET /api/edge/crawlers/traffic?window=1h|24h|7d:
// "Who's crawling you", per crawler identity and verification (requests,
// bandwidth, blocked attempts, top paths). collector.read; one bounded read.

async function GETHandler(request: Request) {
	const m = getMessage();
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	const window = new URL(request.url).searchParams.get("window") ?? "24h";
	if (!isCrawlerWindow(window)) return Response.json({ err: m.MALFORMED_INPUTS, field: "window" }, { status: 400 });
	const { traceReadScope, queryScopedTracesSql } = await import("@/lib/platform/traces/clickhouse-read");
	const scope = await traceReadScope(session.databaseConfigId);
	const { sql, params } = crawlerTrafficQuery(scope.table, new Date(), window);
	const { data, err } = await queryScopedTracesSql(sql, scope, session.databaseConfigId, { query_params: params, clickhouse_settings: { max_execution_time: 15 } });
	if (err) return Response.json({ err: m.CRAWL_TRAFFIC_FAILED }, { status: 502 });
	return Response.json({ window, rows: parseCrawlerTraffic((Array.isArray(data) ? data : []) as Record<string, unknown>[]) });
}

export const GET = withCurrentOrganisationPermission("collector.read", GETHandler);
