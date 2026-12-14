import { EXCLUDE_CODING_AGENT_WHERE } from "@/helpers/server/platform";
import { getTraceMappingKeyFullPath } from "@/helpers/server/trace";
import { HAS_LLM_SPAN_SQL } from "@/lib/platform/generation-health/sql";
import { RELEASE_SQL } from "./release-sql";

// SHIELD: release tracking — the SQL behind the Releases tab and the
// release.regression alert.
//
// Every value a caller supplies (application, release, times) is a bound
// ClickHouse parameter ({name:Type}); only fixed fragments are interpolated.
// These are the raw otel_traces reads: bounded by application (ServiceName
// leads the table's sort key) and by a window no longer than the raw table
// keeps rows (RELEASE_LOOKBACK_HOURS). The apps list and each app's release
// list read the release rollup (trace-rollups/release-rollup.ts) where it holds the hours
// (rollup-sql.ts); these are what they fall back to.

/** The longest look-back a release read takes: what the raw trace table keeps (OTEL_TTL_HOURS). */
export const RELEASE_LOOKBACK_HOURS = 30 * 24;
/** At most this many releases are listed per application. */
export const MAX_RELEASES = 50;
/** At most this many applications are listed. */
export const MAX_APPS = 100;

// SHIELD: one definition, shared with the release rollup's view.
export { RELEASE_SQL };

export const IS_ERROR_SQL = `StatusCode IN ('Error', 'STATUS_CODE_ERROR')`;

/** The one cost a span records: gen_ai.usage.cost, priced by the SDK at list rates (an estimate). */
export const COST_KEY_SQL = () => `SpanAttributes['${getTraceMappingKeyFullPath("cost")}']`;

export const TOTAL_TOKENS_SQL = `coalesce(toFloat64OrNull(SpanAttributes['gen_ai.usage.total_tokens']), toFloat64OrZero(SpanAttributes['gen_ai.usage.input_tokens']) + toFloat64OrZero(SpanAttributes['gen_ai.usage.output_tokens']))`;

/** An application's AI calls: LLM spans, coding agents left out (they are people's tools, not apps). */
export const AI_CALL_WHERE = `${HAS_LLM_SPAN_SQL} AND ${EXCLUDE_CODING_AGENT_WHERE}`;

/** Binds values as ClickHouse query parameters. */
export class QueryParams {
	readonly values: Record<string, unknown> = {};
	private n = 0;
	add(type: string, value: unknown): string {
		const name = `p${this.n++}`;
		this.values[name] = value;
		return `{${name}:${type}}`;
	}
}

export type Window = { start: Date; end: Date };

const timeRange = (params: QueryParams, window: Window, column = "Timestamp") =>
	`${column} >= fromUnixTimestamp64Milli(${params.add("Int64", window.start.getTime())}) AND ${column} < fromUnixTimestamp64Milli(${params.add("Int64", window.end.getTime())})`;

export type Sql = { sql: string; params: Record<string, unknown> };

/** Applications with AI calls in the window, most calls first, with how many releases each reported. */
export function appsQuery(table: string, window: Window): Sql {
	const params = new QueryParams();
	const sql = `SELECT ServiceName AS app, count() AS calls, uniqExactIf(${RELEASE_SQL}, ${RELEASE_SQL} != '') AS releases
FROM ${table}
WHERE ${timeRange(params, window)} AND ServiceName != '' AND ${AI_CALL_WHERE}
GROUP BY app
ORDER BY calls DESC
LIMIT ${MAX_APPS}`;
	return { sql, params: params.values };
}

/** One application's releases in the window, newest first by when each was first seen. */
export function releasesQuery(table: string, app: string, window: Window): Sql {
	const params = new QueryParams();
	// SHIELD: cost behind everything — each release's priced model usage while it was live, in the same read.
	const cost = COST_KEY_SQL();
	const sql = `SELECT ${RELEASE_SQL} AS release, min(Timestamp) AS first_seen, max(Timestamp) AS last_seen, count() AS calls, countIf(${IS_ERROR_SQL}) AS errors, any(ResourceAttributes['vcs.ref.head.revision']) AS revision, sum(if(isFinite(toFloat64OrZero(${cost})), toFloat64OrZero(${cost}), 0)) AS cost
FROM ${table}
WHERE ServiceName = ${params.add("String", app)} AND ${timeRange(params, window)} AND ${AI_CALL_WHERE}
GROUP BY release
HAVING release != ''
ORDER BY first_seen DESC
LIMIT ${MAX_RELEASES}`;
	return { sql, params: params.values };
}

/** Where a release's own spans are: its application, its release, the window. */
function releaseWhere(params: QueryParams, app: string, release: string, window: Window): string {
	return `ServiceName = ${params.add("String", app)} AND ${RELEASE_SQL} = ${params.add("String", release)} AND ${timeRange(params, window)} AND ${AI_CALL_WHERE}`;
}

/** A release's span metrics over a window. Cost per call divides by every call; costed counts calls that carried a cost. */
export function releaseMetricsQuery(table: string, app: string, release: string, window: Window): Sql {
	const params = new QueryParams();
	const cost = COST_KEY_SQL();
	const sql = `SELECT count() AS calls,
	countIf(notEmpty(${cost})) AS costed,
	sum(toFloat64OrZero(${cost})) AS cost,
	avg(${TOTAL_TOKENS_SQL}) AS tokens_per_call,
	quantile(0.5)(Duration) / 1e6 AS p50_ms,
	quantile(0.95)(Duration) / 1e6 AS p95_ms,
	countIf(${IS_ERROR_SQL}) AS errors
FROM ${table}
WHERE ${releaseWhere(params, app, release, window)}`;
	return { sql, params: params.values };
}

/** The mean evaluation score of a release's spans (each evaluation's scores averaged), and how many were scored. */
export function releaseEvaluationQuery(evaluationTable: string, tracesTable: string, app: string, release: string, window: Window): Sql {
	const params = new QueryParams();
	const sql = `SELECT count() AS scored, avg(arrayAvg(mapValues(scores))) AS score
FROM ${evaluationTable}
WHERE length(mapValues(scores)) > 0 AND span_id IN (
	SELECT SpanId FROM ${tracesTable} WHERE ${releaseWhere(params, app, release, window)}
)`;
	return { sql, params: params.values };
}

/**
 * Guard interventions (blocked or redacted) and prompt-injection detections
 * an application reported in a window. These tables carry the application
 * (client) but not its release, so they are read by the release's own window:
 * a comparison's two windows never overlap, which keeps them apart.
 */
export function securityEventsQuery(table: string, tenant: string, app: string, window: Window, kind: "guard" | "injection"): Sql {
	const params = new QueryParams();
	const counted = kind === "guard" ? `countIf(action IN ('block', 'deny', 'redact'))` : "count()";
	const sql = `SELECT ${counted} AS events
FROM ${table}
WHERE database_config_id = ${params.add("String", tenant)} AND client = ${params.add("String", app)} AND ${timeRange(params, window, "occurred_at")}`;
	return { sql, params: params.values };
}

/** A release's feedback in a window: how many, and the mean score on a 0–1 scale. */
export function releaseFeedbackQuery(table: string, tenant: string, app: string, release: string, window: Window): Sql {
	const params = new QueryParams();
	const sql = `SELECT count() AS rated, avg(normalised) AS score
FROM ${table} FINAL
WHERE database_config_id = ${params.add("String", tenant)} AND service_name = ${params.add("String", app)} AND service_version = ${params.add("String", release)} AND ${timeRange(params, window, "created_at")}`;
	return { sql, params: params.values };
}
