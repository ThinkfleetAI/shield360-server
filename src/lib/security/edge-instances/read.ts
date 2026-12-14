import { listEdgeInstances } from "@/lib/platform/edge/store";
import { queryScopedTracesSql, traceReadScope } from "@/lib/platform/traces/clickhouse-read";
import type { RuntimeWindow } from "@/lib/security/runtime-events/shared";
import {
	buildEdgeInstancesQuery,
	buildEdgeLiveQuery,
	mergeEdgeInstances,
	toEdgeInstance,
	toEdgeLiveRow,
	type EdgeInstance,
	type EdgeLiveFilters,
	type EdgeLiveRow,
} from "@/lib/security/edge-instances/shared";

// SHIELD: Shield360 Edge instances and live requests from the data source's
// own otel_traces, and enrollments from Shield360's database, both for the
// caller's environment only (resolved by the route).

const SETTINGS = { max_execution_time: 20 };

async function rows(databaseConfigId: string, build: (table: string) => { sql: string; params: Record<string, unknown> }) {
	const scope = await traceReadScope(databaseConfigId);
	const { sql, params } = build(scope.table);
	const { data, err } = await queryScopedTracesSql(sql, scope, databaseConfigId, { query_params: params, clickhouse_settings: SETTINGS });
	if (err) throw new Error(typeof err === "string" ? err : "Edge instances could not be read.");
	return (Array.isArray(data) ? data : []) as Record<string, unknown>[];
}

export async function readEdgeInstances(databaseConfigId: string, window: RuntimeWindow): Promise<EdgeInstance[]> {
	const [seen, enrolled] = await Promise.all([rows(databaseConfigId, (t) => buildEdgeInstancesQuery(t, window)), listEdgeInstances(databaseConfigId)]);
	return mergeEdgeInstances(
		seen.map(toEdgeInstance),
		enrolled.filter((e) => !e.revokedAt)
	);
}

export async function readEdgeLive(databaseConfigId: string, filters: EdgeLiveFilters): Promise<EdgeLiveRow[]> {
	return (await rows(databaseConfigId, (t) => buildEdgeLiveQuery(t, filters))).map(toEdgeLiveRow);
}
