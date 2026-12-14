import type { MetricParams } from "@/lib/platform/common";
import { getFilterWhereCondition } from "@/helpers/server/platform";
import { queryScopedTracesSql, scopedWhere, traceReadScope } from "@/lib/platform/traces/clickhouse-read";
import { ALL_STATUS_CODES, ERROR_STATUS_CODES } from "@/lib/platform/traces/explore-filters";
import { createHash } from "crypto";
import { cachedJson } from "@/lib/cache/shared-json-cache";

// SHIELD: traces explorer — the facet sidebar and the duration bounds. Each
// facet runs over the same filters as the traces list (getFilterWhereCondition
// with selectedConfig), so its counts agree with the rows. The status facet
// counts every status, so "Errors" shows how many failed even while the list
// shows only the OK ones.

export const TRACE_FACET_FIELDS = {
	service: "ServiceName",
	operation: "SpanName",
	http_status: "if(SpanAttributes['http.response.status_code'] != '', SpanAttributes['http.response.status_code'], SpanAttributes['http.status_code'])",
	http_route: "SpanAttributes['http.route']",
} as const;
export type TraceFacetField = keyof typeof TRACE_FACET_FIELDS | "status";
export type TraceFacetValue = { value: string; count: number };
export const TRACE_FACET_VALUES = 10;

const STATUS_SQL = `if(StatusCode IN (${ERROR_STATUS_CODES.map((c) => `'${c}'`).join(", ")}), 'error', 'ok')`;

export type TraceFacets = {
	facets: Record<string, TraceFacetValue[]>;
	duration: { p50: number | null; p90: number | null; p99: number | null; max: number | null };
};

const num = (v: unknown): number | null => {
	const n = Number(v);
	return Number.isFinite(n) ? n : null;
};

/** The facets and duration bounds of the traces the filters select. */
/**
 * The window with both ends on the minute, so the facet reads of page loads
 * within one minute are the same SQL and share one cached result.
 */
export function facetWindow(params: MetricParams): MetricParams {
	const floor = (value: Date | string) => {
		const ms = new Date(value).getTime();
		return Number.isFinite(ms) ? new Date(Math.floor(ms / 60_000) * 60_000).toISOString() : value;
	};
	if (!params.timeLimit) return params;
	return { ...params, timeLimit: { ...params.timeLimit, start: floor(params.timeLimit.start), end: floor(params.timeLimit.end) } };
}

// Facets scan every span in the window (tens of millions over a day), so one
// minute's result is shared by every page load and pod that asks the same.
export const TRACE_FACET_CACHE_MS = 60_000;

export async function getTraceFacets(input: MetricParams): Promise<TraceFacets> {
	const params = facetWindow(input);
	const scope = await traceReadScope(params.databaseConfigId);
	// SHIELD: shared filter bar — its clauses bound (same names in both, same values).
	const bound: Record<string, unknown> = {};
	const where = scopedWhere(scope, getFilterWhereCondition(params, true, bound));
	const everyStatus = scopedWhere(scope, getFilterWhereCondition({ ...params, statusCode: ALL_STATUS_CODES }, true, bound));
	const parts = [
		...Object.entries(TRACE_FACET_FIELDS).map(
			([facet, expr]) => `(SELECT '${facet}' AS facet, toString(${expr}) AS value, CAST(count() AS INTEGER) AS count
			FROM ${scope.table} WHERE ${where} AND notEmpty(toString(${expr}))
			GROUP BY value ORDER BY count DESC LIMIT ${TRACE_FACET_VALUES})`
		),
		`(SELECT 'status' AS facet, ${STATUS_SQL} AS value, CAST(count() AS INTEGER) AS count
			FROM ${scope.table} WHERE ${everyStatus} GROUP BY value ORDER BY count DESC)`,
	];
	// No abort signal: the read is shared, so one reader leaving must not cancel it for the rest.
	const run = (query: string) =>
		queryScopedTracesSql(query, scope, params.databaseConfigId, { clickhouse_settings: { max_execution_time: 15 }, ...(Object.keys(bound).length ? { query_params: bound } : {}) });
	const facetSql = parts.join(" UNION ALL ");
	const durationSql = `SELECT quantiles(0.5, 0.9, 0.99)(Duration / 1000000) AS q, max(Duration) / 1000000 AS max FROM ${scope.table} WHERE ${where}`;
	const key = `trace-facets:v1:${createHash("sha256").update(JSON.stringify([scope.table, facetSql, durationSql, bound])).digest("hex")}`;
	return cachedJson(key, TRACE_FACET_CACHE_MS, () => readFacets(run, facetSql, durationSql));
}

async function readFacets(
	run: (query: string) => ReturnType<typeof queryScopedTracesSql>,
	facetSql: string,
	durationSql: string
): Promise<TraceFacets> {
	const [facetResult, durationResult] = await Promise.all([run(facetSql), run(durationSql)]);
	if (facetResult.err) throw new Error(typeof facetResult.err === "string" ? facetResult.err : "trace facets failed");
	const facets: Record<string, TraceFacetValue[]> = {};
	for (const row of (facetResult.data as { facet: string; value: string; count: number }[]) || []) {
		(facets[row.facet] ||= []).push({ value: String(row.value), count: Number(row.count) || 0 });
	}
	const d = ((durationResult.data as { q?: unknown[]; max?: unknown }[]) || [])[0] || {};
	const q = Array.isArray(d.q) ? d.q : [];
	return { facets, duration: { p50: num(q[0]), p90: num(q[1]), p99: num(q[2]), max: num(d.max) } };
}
