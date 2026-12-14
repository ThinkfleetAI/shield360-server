import getMessage from "@/constants/messages";
import { resolveSignalReadContext } from "@/lib/platform/connectors/datasource/facade";
import { queryScopedTracesSql, traceReadScope } from "@/lib/platform/traces/clickhouse-read";
import { buildFunnelQuery, funnelResultOf, type FunnelDefinition, type FunnelResult } from "@/lib/platform/traces/funnel";
import { COMPARE_LIMITS, compareSpanOf, compareTraces, type CompareRow, type CompareSummary } from "@/lib/platform/traces/compare";
import { SavedViewError, type SavedViewScope } from "@/lib/platform/saved-views/scope";

// SHIELD: trace funnels and trace compare — the reads. Both run on the
// environment the session resolves to (SavedViewScope: a database config of
// a project in the caller's organisation, never an id from the request).
// Funnels and the "typical trace" need SQL, so they need a ClickHouse traces
// source; comparing two given traces works on any source through the
// data-source contract (getTraceSpans).

async function clickhouseSource(scope: SavedViewScope): Promise<string> {
	const { descriptor } = await resolveSignalReadContext("traces", { dbConfigId: scope.databaseConfigId, projectId: scope.projectId });
	if (descriptor.type !== "clickhouse") throw new SavedViewError(getMessage().TRACE_FUNNEL_UNSUPPORTED, 422);
	return descriptor.dbConfigId || scope.databaseConfigId;
}

/** One funnel over one window, in one bounded query. */
export async function runFunnel(scope: SavedViewScope, def: FunnelDefinition, window: { startMs: number; endMs: number }, signal?: AbortSignal): Promise<FunnelResult> {
	const dbConfigId = await clickhouseSource(scope);
	const table = await traceReadScope(dbConfigId);
	const q = buildFunnelQuery(def, window, table.table);
	const result = await queryScopedTracesSql(q.sql, table, dbConfigId, { query_params: q.params, clickhouse_settings: q.settings as never, ...(signal ? { abort_signal: signal } : {}) });
	if (result.err) throw new SavedViewError(getMessage().TRACE_FUNNEL_FAILED, 503);
	const row = ((result.data as Record<string, unknown>[]) || [])[0];
	return funnelResultOf(def, row, window, q.sample);
}

/**
 * The service's typical trace for a trace: same root service and operation,
 * within a day either side, whose duration is nearest the median. Bounded:
 * root spans only, at most 10,000 read for the median, 15 s.
 */
export async function typicalTraceId(scope: SavedViewScope, traceId: string): Promise<string | null> {
	const dbConfigId = await clickhouseSource(scope);
	const table = await traceReadScope(dbConfigId);
	const sql = `WITH root AS (
	SELECT ServiceName AS svc, SpanName AS op, Timestamp AS ts FROM ${table.table}
	WHERE TraceId = {traceId:String} AND ParentSpanId = '' LIMIT 1
),
candidates AS (
	SELECT TraceId, Duration FROM ${table.table}
	WHERE ParentSpanId = '' AND ServiceName = (SELECT svc FROM root) AND SpanName = (SELECT op FROM root)
	AND Timestamp BETWEEN (SELECT ts FROM root) - INTERVAL 1 DAY AND (SELECT ts FROM root) + INTERVAL 1 DAY
	AND TraceId != {traceId:String}
	LIMIT 10000
)
SELECT TraceId FROM candidates
ORDER BY abs(toFloat64(Duration) - (SELECT quantile(0.5)(toFloat64(Duration)) FROM candidates)) ASC
LIMIT 1`;
	const result = await queryScopedTracesSql(sql, table, dbConfigId, { query_params: { traceId }, clickhouse_settings: { max_execution_time: 15 } });
	if (result.err) throw new SavedViewError(getMessage().TRACE_COMPARE_FAILED, 503);
	const id = ((result.data as { TraceId?: string }[]) || [])[0]?.TraceId;
	return typeof id === "string" && id ? id : null;
}

export type TraceCompare = { a: string; b: string; baseline: "trace" | "typical"; rows: CompareRow[]; summary: CompareSummary };

/** Trace A against trace B (or A's typical trace), span tree by span tree. */
export async function compareTraceIds(scope: SavedViewScope, a: string, b: string | null): Promise<TraceCompare> {
	const m = getMessage();
	const other = b ?? (await typicalTraceId(scope, a));
	if (!other) throw new SavedViewError(m.TRACE_COMPARE_NO_TYPICAL, 404);
	const { adapter } = await resolveSignalReadContext("traces", { dbConfigId: scope.databaseConfigId, projectId: scope.projectId });
	const [aSpans, bSpans] = await Promise.all([adapter.getTraceSpans(a), adapter.getTraceSpans(other)]).catch(() => {
		throw new SavedViewError(m.TRACE_COMPARE_FAILED, 503);
	});
	if (!aSpans.length || !bSpans.length) throw new SavedViewError(m.TRACE_COMPARE_NOT_FOUND, 404);
	const { rows, summary } = compareTraces(aSpans.slice(0, COMPARE_LIMITS.spans + 1).map(compareSpanOf), bSpans.slice(0, COMPARE_LIMITS.spans + 1).map(compareSpanOf));
	return { a, b: other, baseline: b ? "trace" : "typical", rows, summary };
}
