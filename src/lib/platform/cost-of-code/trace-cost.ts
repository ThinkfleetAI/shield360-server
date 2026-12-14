import { queryScopedTracesSql, traceReadScope } from "@/lib/platform/traces/clickhouse-read";
import { traceCostOf, type TraceCost } from "@/lib/workspaces/detail-summaries";
import { costOfCodeQuerySettings } from "./limits";
import { MAX_WINDOW_DAYS } from "./queries";
import { assertTableRef, COST_EXPR, ENTRY_EXPR, HAS_MODEL_KEY_EXPR, INPUT_EXPR, MODEL_EXPR, OUTPUT_EXPR } from "./sql";

// SHIELD: workspace detail drawers — what one trace's model calls cost, for
// Finance's panel on a "Cost of code" example (the trace page is
// Engineering's). Two fixed statements over the tenant's own otel_traces, the
// trace and span ids bound as parameters: spend by model, and the trace's
// root and example spans. Names, durations, tokens and cost only: no
// attributes, prompts or responses are read.

const WINDOW = `Timestamp >= now() - toIntervalDay(${MAX_WINDOW_DAYS})`;

export function traceCostSql(table: string): { models: string; spans: string } {
	const from = assertTableRef(table);
	return {
		models: `SELECT ${MODEL_EXPR} AS model, count() AS calls, sum(${COST_EXPR}) AS cost, sum(${INPUT_EXPR}) AS input_tokens, sum(${OUTPUT_EXPR}) AS output_tokens, toString(min(Timestamp)) AS started_at
FROM ${from}
WHERE ${WINDOW} AND TraceId = {traceId:String} AND ${HAS_MODEL_KEY_EXPR} AND notEmpty(${MODEL_EXPR})
GROUP BY model ORDER BY cost DESC LIMIT 20`,
		spans: `SELECT ServiceName AS service, SpanName AS operation, ${ENTRY_EXPR} AS entry, Duration AS duration_ns, toString(Timestamp) AS started_at, ${MODEL_EXPR} AS model, ${COST_EXPR} AS cost,
	(ParentSpanId = '') AS is_root, (SpanId = {spanId:String}) AS is_example
FROM ${from}
WHERE ${WINDOW} AND TraceId = {traceId:String} AND (ParentSpanId = '' OR SpanId = {spanId:String})
LIMIT 4`,
	};
}

/** The trace's cost, or null when the tenant holds no span of it in the window. */
export async function traceCost(tenantId: string, traceId: string, spanId: string, signal?: AbortSignal): Promise<TraceCost | null> {
	const scope = await traceReadScope(tenantId);
	const sql = traceCostSql(scope.table);
	const run = async (statement: string) => {
		const { err, data } = await queryScopedTracesSql(statement, scope, tenantId, {
			query_params: { traceId, spanId },
			clickhouse_settings: costOfCodeQuerySettings(),
			...(signal ? { abort_signal: signal } : {}),
		});
		if (err) throw new Error(typeof err === "string" ? err : String((err as Error)?.message || err));
		return Array.isArray(data) ? (data as Record<string, unknown>[]) : [];
	};
	const [models, spans] = await Promise.all([run(sql.models), run(sql.spans)]);
	return traceCostOf(traceId, models, spans);
}
