// SHIELD: the SQL a background telemetry query runs.
//
// The same filter the Telemetry list applies (getFilterWhereCondition over the
// stored, validated parameters — never SQL from the request), newest first,
// without the span events and links, read in two phases a page at a time:
// the page's keys from the narrow columns (or the trace index), then those
// rows in full. No statement ever sorts the wide columns of the whole window,
// so memory stays that of one page whatever the result's size.

import { getFilterWhereCondition } from "@/helpers/server/platform";
import type { MetricParams } from "@/lib/platform/common";
import { hasAgentLoopFilter } from "@/lib/platform/agent-loop/classify";
import { hasGenerationHealthFilter } from "@/lib/platform/generation-health/classify";
import { escapeClickHouseString } from "@/lib/clickhouse-escape";
import { listKeysSql, type ListCursor, type ListKey } from "@/lib/platform/request/list-page";

/** Rows one background query may return, unless configured lower or higher. */
export const DEFAULT_MAX_RESULT_ROWS = 1_000_000;
/** Keys (and so full rows) read per page. */
export const PAGE_ROWS = 2_000;

export function maxResultRows(env: Record<string, string | undefined> = process.env): number {
	const parsed = Number(env.SHIELD360_QUERY_JOB_MAX_ROWS);
	return Number.isSafeInteger(parsed) && parsed > 0 ? Math.min(parsed, 10_000_000) : DEFAULT_MAX_RESULT_ROWS;
}

export const RESULT_COLUMNS = [
	"Timestamp",
	"TraceId",
	"SpanId",
	"ParentSpanId",
	"ServiceName",
	"SpanName",
	"SpanKind",
	"StatusCode",
	"StatusMessage",
	"Duration",
	"ResourceAttributes",
	"SpanAttributes",
] as const;

export const NEWEST_FIRST = "ORDER BY Timestamp DESC, SpanId DESC";

/**
 * SHIELD: shared filter bar — the filter bar's clauses are written as bound
 * placeholders (the `{}` passed to getFilterWhereCondition); their values,
 * named the same way every time, are `filterClauseParams(params)`, which
 * the runner sends with every query.
 */
export function filterClauseParams(params: MetricParams): Record<string, unknown> {
	const bound: Record<string, unknown> = {};
	getFilterWhereCondition(params, true, bound);
	return bound;
}

export function oneRowPerTrace(params: MetricParams): boolean {
	return hasGenerationHealthFilter(params.selectedConfig?.generationHealth) || hasAgentLoopFilter(params.selectedConfig?.agentLoop);
}

/** How many rows the query matches. */
export function countSql(tracesTable: string, params: MetricParams): string {
	const total = oneRowPerTrace(params) ? "uniqExact(TraceId)" : "count()";
	return `SELECT toUInt64(${total}) AS total FROM ${tracesTable} WHERE ${getFilterWhereCondition(params, true, {})}`;
}

/**
 * One page of keys, newest first. A cursor continues after the previous page;
 * one row per trace pages by offset instead, as the list does.
 */
export function pageKeysSql(opts: {
	table: string;
	where: string;
	params: MetricParams;
	limit: number;
	offset: number;
	cursor: ListCursor | null;
}): string {
	const perTrace = oneRowPerTrace(opts.params);
	return listKeysSql({
		table: opts.table,
		where: opts.where,
		orderBy: NEWEST_FIRST,
		oneRowPerTrace: perTrace,
		limit: opts.limit,
		offset: perTrace ? opts.offset : 0,
		sliceStart: null,
		cursor: perTrace ? null : opts.cursor,
	});
}

/** The full rows of one page's keys, bounded to the seconds the page spans. */
export function pageRowsSql(opts: { tracesTable: string; params: MetricParams; keys: ListKey[] }): string {
	const secs = opts.keys.map((key) => Number(key.sec)).filter(Number.isFinite);
	const tuples = Array.from(
		new Set(opts.keys.map((key) => `('${escapeClickHouseString(String(key.TraceId))}', '${escapeClickHouseString(String(key.SpanId))}')`))
	).join(", ");
	const conjuncts = [
		`Timestamp >= toDateTime(${Math.floor(Math.min(...secs))})`,
		`Timestamp < toDateTime(${Math.floor(Math.max(...secs)) + 1})`,
		`(TraceId, SpanId) IN (${tuples})`,
	];
	// The agent-loop filter is a subquery over the whole window; the keys carry it.
	if (!hasAgentLoopFilter(opts.params.selectedConfig?.agentLoop)) conjuncts.push(`(${getFilterWhereCondition(opts.params, true, {})})`);
	return `SELECT ${RESULT_COLUMNS.join(", ")} FROM ${opts.tracesTable} WHERE ${conjuncts.join(" AND ")}`;
}
