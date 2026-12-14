// SHIELD: unified explore — the server's reads for "Both": a page of log
// lines and a page of spans, each through its own read facade (the project's
// own database or bound source, the same limits, columns and masking the Logs
// and Traces lists have), merged by time; and the two volume series as one.
//
// Every read is bounded: the request's time window (validated by the route),
// a LIMIT of at most EXPLORE_MAX_PAGE rows per source, and keyset cursors
// rather than OFFSET. No span count is read: the list needs none.

import type { MetricParams } from "@/lib/platform/common";
import { getLogs, getLogsSummary } from "@/lib/platform/logs/read";
import { getTraceSummary, listTraceRecords } from "@/lib/platform/traces/read";
import { decodeLogCursor } from "@/lib/platform/logs/stream";
import { MAX_FILTER_CLAUSES, MAX_FILTER_VALUE, type FilterClause } from "@/lib/platform/filter-query/model";
import { mergeExploreBuckets, mergeExplorePage, type ExploreBucket, type ExploreCursor, type ExploreRow } from "./merge";

export type ExploreSources = { logs: boolean; spans: boolean };

/** Keys only the log list reads; the span list is given none of them. */
const LOG_ONLY_KEYS = ["search", "severities", "logSources", "traceIds", "spanIds"] as const;

/**
 * The span list's filter for the same question the log list is asked: the
 * shared filters as they are, the log search as a span-name search, and a
 * trace's logs as that trace's spans. Clauses are added only while there is
 * room, so a full filter is never made invalid. (Statuses are the span
 * facet's own; "Both" opens with OK and errors chosen.)
 */
export function spanExploreConfig(selectedConfig: Record<string, unknown> | undefined): Record<string, unknown> {
	const config: Record<string, unknown> = { ...(selectedConfig || {}) };
	for (const key of LOG_ONLY_KEYS) delete config[key];
	const clauses: FilterClause[] = Array.isArray(selectedConfig?.filterClauses) ? [...(selectedConfig!.filterClauses as FilterClause[])] : [];
	const room = () => clauses.length < MAX_FILTER_CLAUSES;
	const search = typeof selectedConfig?.search === "string" ? selectedConfig.search.trim().slice(0, MAX_FILTER_VALUE) : "";
	if (search && room()) clauses.push({ scope: "field", key: "span_name", op: "contains", values: [search] });
	const ids = (key: "traceIds" | "spanIds") =>
		(Array.isArray(selectedConfig?.[key]) ? (selectedConfig![key] as unknown[]) : []).map(String).filter((id) => /^[0-9a-fA-F]{1,64}$/.test(id)).slice(0, 20);
	const traceIds = ids("traceIds");
	if (traceIds.length && room()) clauses.push({ scope: "field", key: "trace_id", op: "is", values: traceIds });
	const spanIds = ids("spanIds");
	if (spanIds.length && room()) clauses.push({ scope: "field", key: "span_id", op: "is", values: spanIds });
	if (clauses.length) config.filterClauses = clauses;
	return config;
}

/** One merged page, and where it continues (null at the end of both). */
export async function readExplorePage(
	params: MetricParams,
	sources: ExploreSources,
	from: ExploreCursor,
	limit: number
): Promise<{ err: string | null; rows: ExploreRow[]; nextCursor: ExploreCursor | null; errors: { logs?: string; spans?: string } }> {
	const readLogs = sources.logs && !from.logs.done;
	const readSpans = sources.spans && !from.spans.done;
	const logCursor = from.logs.cursor ? decodeLogCursor(from.logs.cursor) : null;
	const [logs, spans] = await Promise.all([
		readLogs
			? getLogs({
					...params,
					limit,
					offset: logCursor && logCursor !== "invalid" ? 0 : from.logs.offset || 0,
					sorting: { type: "Timestamp", direction: "desc" },
					...(logCursor && logCursor !== "invalid" ? { logCursor, logDirection: "older" as const } : {}),
				})
			: null,
		readSpans
			? listTraceRecords(
					{
						...params,
						selectedConfig: spanExploreConfig(params.selectedConfig),
						limit,
						offset: from.spans.cursor ? 0 : from.spans.offset || 0,
						sorting: {},
						...(from.spans.cursor ? { cursor: from.spans.cursor } : {}),
					},
					{ count: false, loops: false }
				)
			: null,
	]);
	const errors: { logs?: string; spans?: string } = {};
	if (logs?.err) errors.logs = String(logs.err);
	if (spans && "err" in spans && spans.err) errors.spans = String(spans.err);
	const logRecords = logs && !logs.err ? (logs.records as Record<string, unknown>[]) : null;
	const spanRecords = spans && !("err" in spans && spans.err) ? (((spans as { records?: unknown }).records as Record<string, unknown>[]) ?? []) : null;
	// A source that failed is left where it was (so a retry reads the same
	// page), and the other is still shown; when every source asked failed,
	// the page is an error.
	const merged = mergeExplorePage({
		logs: readLogs ? logRecords : null,
		spans: readSpans ? spanRecords : null,
		limit,
		from: {
			logs: sources.logs ? from.logs : { done: true },
			spans: sources.spans ? from.spans : { done: true },
		},
	});
	const failed = [readLogs && !logRecords, readSpans && !spanRecords].filter(Boolean).length;
	const asked = [readLogs, readSpans].filter(Boolean).length;
	return {
		err: asked > 0 && failed === asked ? errors.logs || errors.spans || null : null,
		rows: merged.rows,
		nextCursor: merged.next,
		errors,
	};
}

/** The volume of log lines and of spans over the window, in the same buckets. */
export async function readExploreHistogram(
	params: MetricParams,
	sources: ExploreSources
): Promise<{ err: string | null; buckets: ExploreBucket[]; totals: { logs: number; spans: number } }> {
	const [logs, spans] = await Promise.all([
		sources.logs ? getLogsSummary(params) : null,
		sources.spans ? getTraceSummary({ ...params, selectedConfig: spanExploreConfig(params.selectedConfig) }, "traces", false) : null,
	]);
	const logBuckets = logs && !logs.err ? (logs.buckets as { label: string; count: number }[]) : [];
	const spanBuckets = spans && !spans.err ? ((spans as { buckets?: { label: string; count: number }[] }).buckets ?? []) : [];
	const failedLogs = !!logs?.err;
	const failedSpans = !!spans?.err;
	const allFailed = (sources.logs ? failedLogs : true) && (sources.spans ? failedSpans : true);
	return {
		err: allFailed ? String(logs?.err || spans?.err || "") || null : null,
		buckets: mergeExploreBuckets(logBuckets, spanBuckets),
		totals: {
			logs: logBuckets.reduce((n, b) => n + (Number(b.count) || 0), 0),
			spans: spanBuckets.reduce((n, b) => n + (Number(b.count) || 0), 0),
		},
	};
}
