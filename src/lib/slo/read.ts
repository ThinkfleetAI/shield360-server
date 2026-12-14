import { isMissingTable } from "@/lib/platform/clickhouse/errors";
import { QUERY_SECONDS, type Query } from "@/lib/slo/sql";

// SHIELD: SLO reads — run a built query on an environment's own trace
// database. A database no trace has reached yet reads as empty.

export type Row = Record<string, unknown>;
/** Runs a query whose SQL names `__TRACES__` or `__ROLLUP__` for the environment's tables. */
export type SloReader = (q: Query) => Promise<Row[]>;

export function traceReader(databaseConfigId: string): SloReader {
	return async (q) => {
		const [{ traceReadScope, queryScopedTracesSql }, { siblingTableFor }, { ROLLUP_HOURLY_TABLE }] = await Promise.all([
			import("@/lib/platform/traces/clickhouse-read"),
			import("@/lib/platform/telemetry/table-ref"),
			import("@/lib/platform/telemetry/trace-rollups/schema"),
		]);
		const scope = await traceReadScope(databaseConfigId);
		const sql = q.sql.replaceAll("__TRACES__", scope.table).replaceAll("__ROLLUP__", siblingTableFor(scope.table, ROLLUP_HOURLY_TABLE));
		const { err, data } = await queryScopedTracesSql(sql, scope, databaseConfigId, {
			query_params: q.params,
			clickhouse_settings: { max_execution_time: QUERY_SECONDS },
		});
		if (err) {
			if (isMissingTable(err)) return [];
			throw new Error(typeof err === "string" ? err.slice(0, 300) : "trace read failed");
		}
		return Array.isArray(data) ? (data as Row[]) : [];
	};
}

export const num = (v: unknown): number => {
	const n = typeof v === "number" ? v : Number(v);
	return Number.isFinite(n) ? n : 0;
};
