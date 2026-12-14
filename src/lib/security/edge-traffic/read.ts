import { queryScopedTracesSql, traceReadScope } from "@/lib/platform/traces/clickhouse-read";
import { stepFor, type RuntimeWindow } from "@/lib/security/runtime-events/shared";
import { buildEdgeTrafficQueries, toEdgeTraffic, type EdgeTrafficAnswer, type EdgeTrafficFilters, type EdgeTrafficQueries } from "@/lib/security/edge-traffic/shared";

// SHIELD: Shield360 Edge traffic, read from the data source's own
// otel_traces. The database is the tenant boundary: the caller's config is
// resolved by the route, never named by the request.

const SETTINGS = { max_execution_time: 20 };
const KEYS = ["totals", "series", "routes", "hosts", "paths", "clientKinds"] as const;

export async function readEdgeTraffic(databaseConfigId: string, window: RuntimeWindow, filters: EdgeTrafficFilters): Promise<EdgeTrafficAnswer> {
	const scope = await traceReadScope(databaseConfigId);
	const queries = buildEdgeTrafficQueries(scope.table, window, filters);
	const rows = await Promise.all(
		KEYS.map(async (k) => {
			const { sql, params } = queries[k];
			const { data, err } = await queryScopedTracesSql(sql, scope, databaseConfigId, { query_params: params, clickhouse_settings: SETTINGS });
			if (err) throw new Error(typeof err === "string" ? err : "Edge traffic could not be read.");
			return (Array.isArray(data) ? data : []) as Record<string, unknown>[];
		})
	);
	return toEdgeTraffic(Object.fromEntries(KEYS.map((k, i) => [k, rows[i]])) as Record<keyof EdgeTrafficQueries, Record<string, unknown>[]>, stepFor(window));
}

/** SHIELD: Application security — only the routes part, for the apps list: which route serves which app. */
export async function readEdgeRoutes(databaseConfigId: string, window: RuntimeWindow): Promise<{ route: string; app: string; last: string }[]> {
	const scope = await traceReadScope(databaseConfigId);
	const { sql, params } = buildEdgeTrafficQueries(scope.table, window, {}).routes;
	const { data, err } = await queryScopedTracesSql(sql, scope, databaseConfigId, { query_params: params, clickhouse_settings: SETTINGS });
	if (err) throw new Error(typeof err === "string" ? err : "Edge traffic could not be read.");
	return ((Array.isArray(data) ? data : []) as Record<string, unknown>[]).map((r) => ({ route: String(r.route ?? ""), app: String(r.app ?? ""), last: String(r.last ?? "") }));
}
