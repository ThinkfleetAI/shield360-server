import { queryScopedTracesSql, traceReadScope } from "@/lib/platform/traces/clickhouse-read";
import { SHIELD360_EVALUATION_TABLE_NAME } from "@/lib/platform/evaluation/table-details";
import { consoleLog } from "@/utils/log";
import { isFlagKey } from "./engine";
import type { ExperimentMetric, VariantMetrics, VariantRange } from "./types";

// SHIELD: feature flags — per-variant numbers, from ClickHouse.
//
// SDKs stamp `shield360.flag.<key>` = the served variation on the span active
// when the flag was evaluated. A trace belongs to the variation one of its
// spans carries (the first one ClickHouse meets, if a trace was served two);
// its calls are the spans in it that are model calls (gen_ai.system set), or,
// in a trace with no model call, the stamped spans themselves (so a flag
// that is not about AI still has calls, and an AI one's cost per call is not
// diluted by the request span it was evaluated in). Per variation: traces, calls, cost per call,
// latency p50 / p95, error rate, and from shield360_evaluation the share of
// evaluations that passed and their mean score.
//
// Every value from the request — the attribute name, the window, a metric's
// attribute, value or evaluation name — is a bound query parameter; the SQL
// text is fixed. The flag key is checked against the key pattern first.
// shield360_feedback does not exist, so feedback is not a column here: a
// person's thumbs up/down is a manual_feedback evaluation and counts there.

type Read = (sql: string, params: Record<string, unknown>) => Promise<Record<string, unknown>[]>;

const RANGE_MS: Record<VariantRange, number> = { "24h": 86_400_000, "7d": 7 * 86_400_000, "30d": 30 * 86_400_000 };
const IS_ERROR = "StatusCode IN ('Error', 'STATUS_CODE_ERROR')";
/** A call of a span `s` of an assigned trace `a` (see the header). */
const IS_CALL = "(s.SpanAttributes['gen_ai.system'] != '' OR (a.ai_calls = 0 AND mapContains(s.SpanAttributes, {attr:String})))";
const IN_WINDOW = "Timestamp >= parseDateTime64BestEffort({from:String}, 9) AND Timestamp < parseDateTime64BestEffort({to:String}, 9)";
const MAX_VARIATIONS = 20;

export const flagAttribute = (key: string) => `shield360.flag.${key}`;

/** The window a range ends now. */
export function windowOf(range: VariantRange, now = new Date()): { from: Date; to: Date } {
	return { from: new Date(now.getTime() - RANGE_MS[range]), to: now };
}

const num = (v: unknown): number | null => {
	if (v === null || v === undefined || v === "") return null;
	const n = Number(v);
	return Number.isFinite(n) ? n : null;
};

/** The traces of each variation and how many model calls each has, as a CTE over `table`. */
const assigned = (table: string) => `assigned AS (
	SELECT
		TraceId,
		anyIf(SpanAttributes[{attr:String}], mapContains(SpanAttributes, {attr:String})) AS variation,
		countIf(SpanAttributes['gen_ai.system'] != '') AS ai_calls
	FROM ${table}
	WHERE ${IN_WINDOW} AND (mapContains(SpanAttributes, {attr:String}) OR SpanAttributes['gen_ai.system'] != '')
	GROUP BY TraceId
	HAVING countIf(mapContains(SpanAttributes, {attr:String})) > 0
)`;

export function variantSql(table: string): string {
	return `WITH ${assigned(table)}
SELECT
	a.variation AS variation,
	uniqExact(s.TraceId) AS traces,
	countIf(${IS_CALL}) AS calls,
	avgIf(toFloat64OrZero(s.SpanAttributes['gen_ai.usage.cost']), ${IS_CALL}) AS cost_per_call,
	quantileIf(0.5)(toFloat64(s.Duration) / 1e6, ${IS_CALL}) AS p50_ms,
	quantileIf(0.95)(toFloat64(s.Duration) / 1e6, ${IS_CALL}) AS p95_ms,
	if(countIf(${IS_CALL}) = 0, NULL, countIf(s.${IS_ERROR} AND ${IS_CALL}) / countIf(${IS_CALL})) AS error_rate
FROM ${table} AS s
INNER JOIN assigned AS a ON s.TraceId = a.TraceId
WHERE ${IN_WINDOW.replaceAll("Timestamp", "s.Timestamp")}
GROUP BY variation
ORDER BY variation
LIMIT ${MAX_VARIATIONS}`;
}

/** The evaluation table beside the traces table (same database). */
export function evaluationTableBeside(tracesTable: string): string {
	const dot = tracesTable.lastIndexOf(".");
	return dot > 0 ? `${tracesTable.slice(0, dot)}.${SHIELD360_EVALUATION_TABLE_NAME}` : SHIELD360_EVALUATION_TABLE_NAME;
}

export function evaluationSql(table: string, filtered: boolean): string {
	return `WITH ${assigned(table)},
spans AS (
	SELECT s.SpanId AS span_id, a.variation AS variation
	FROM ${table} AS s
	INNER JOIN assigned AS a ON s.TraceId = a.TraceId
	WHERE ${IN_WINDOW.replaceAll("Timestamp", "s.Timestamp")}
)
SELECT
	sp.variation AS variation,
	count() AS evaluations,
	countIf(evaluationData.verdict != 'yes') AS passed,
	avg(toFloat64OrZero(toString(scores[evaluationData.evaluation]))) AS mean_score
FROM ${evaluationTableBeside(table)} AS e
ARRAY JOIN evaluationData
INNER JOIN spans AS sp ON e.span_id = sp.span_id
WHERE 1 = 1${filtered ? " AND evaluationData.evaluation = {evaluation:String}" : ""}
GROUP BY variation
LIMIT ${MAX_VARIATIONS}`;
}

/** Reads bound SQL on the tenant's traces database. Throws on a ClickHouse error. */
function liveRead(tenantId: string): { read: Read; table: () => Promise<string> } {
	let tablePromise: Promise<string> | null = null;
	const table = () => (tablePromise ??= traceReadScope(tenantId).then((s) => s.table));
	const read: Read = async (sql, params) => {
		const scope = await traceReadScope(tenantId);
		const { err, data } = await queryScopedTracesSql(sql, scope, tenantId, { query_params: params, clickhouse_settings: { max_execution_time: 30 } });
		if (err) throw new Error(typeof err === "string" ? err : String((err as Error)?.message || err));
		return Array.isArray(data) ? (data as Record<string, unknown>[]) : [];
	};
	return { read, table };
}

export type VariantDeps = { read?: Read; table?: string };

const iso = (d: Date) => d.toISOString();

/** Per-variant numbers of one flag over a window. */
export async function variantMetrics(tenantId: string, flagKey: string, window: { from: Date; to: Date }, deps: VariantDeps = {}): Promise<{ variants: VariantMetrics[]; evaluationsAvailable: boolean }> {
	if (!isFlagKey(flagKey)) return { variants: [], evaluationsAvailable: false };
	const live = liveRead(tenantId);
	const read = deps.read ?? live.read;
	const table = deps.table ?? (await live.table());
	const params = { attr: flagAttribute(flagKey), from: iso(window.from), to: iso(window.to) };
	const rows = await read(variantSql(table), params);
	let evaluations = new Map<string, Record<string, unknown>>();
	let evaluationsAvailable = true;
	try {
		evaluations = new Map((await read(evaluationSql(table, false), params)).map((r) => [String(r.variation), r]));
	} catch (err) {
		evaluationsAvailable = false;
		consoleLog(`Flag variant evaluations unavailable: ${err instanceof Error ? err.message.split("\n")[0].slice(0, 200) : "error"}`);
	}
	const variants = rows.map((r) => {
		const variation = String(r.variation ?? "");
		const e = evaluations.get(variation);
		const evaluated = num(e?.evaluations) ?? 0;
		return {
			variation,
			traces: num(r.traces) ?? 0,
			calls: num(r.calls) ?? 0,
			costPerCall: num(r.calls) ? num(r.cost_per_call) : null,
			latencyP50Ms: num(r.calls) ? num(r.p50_ms) : null,
			latencyP95Ms: num(r.calls) ? num(r.p95_ms) : null,
			errorRate: num(r.error_rate),
			evaluations: evaluated,
			evalPassRate: evaluated ? (num(e?.passed) ?? 0) / evaluated : null,
			evalMeanScore: evaluated ? num(e?.mean_score) : null,
		};
	});
	return { variants, evaluationsAvailable };
}

// ------------------------------------------------------------- experiments

/** Per-arm aggregates for an experiment's metric: n and successes for a rate, n, mean and sample variance for a mean. */
export type ArmAggregate = { variation: string; n: number; successes?: number; mean?: number; variance?: number };

/** The SQL for a metric, and the extra parameters it binds. */
export function metricSql(table: string, metric: ExperimentMetric): { sql: string; params: Record<string, unknown> } {
	const call = IS_CALL;
	const base = (select: string, where: string) => `WITH ${assigned(table)}
SELECT a.variation AS variation, ${select}
FROM ${table} AS s
INNER JOIN assigned AS a ON s.TraceId = a.TraceId
WHERE ${IN_WINDOW.replaceAll("Timestamp", "s.Timestamp")} AND ${where}
GROUP BY variation
LIMIT ${MAX_VARIATIONS}`;
	const mean = (x: string) => `count() AS n, avg(${x}) AS mean, varSamp(${x}) AS variance`;
	switch (metric.kind) {
		case "error_rate":
			return { sql: base(`count() AS n, countIf(s.${IS_ERROR}) AS successes`, call), params: {} };
		case "conversion_attribute":
			// Per trace (a request): converted when any of its spans carries the value.
			return {
				sql: `WITH ${assigned(table)},
per_trace AS (
	SELECT a.variation AS variation, s.TraceId AS trace, max(s.SpanAttributes[{mattr:String}] = {mvalue:String}) AS converted
	FROM ${table} AS s
	INNER JOIN assigned AS a ON s.TraceId = a.TraceId
	WHERE ${IN_WINDOW.replaceAll("Timestamp", "s.Timestamp")}
	GROUP BY variation, trace
)
SELECT variation, count() AS n, sum(converted) AS successes
FROM per_trace
GROUP BY variation
LIMIT ${MAX_VARIATIONS}`,
				params: { mattr: metric.attribute ?? "", mvalue: metric.value ?? "" },
			};
		case "cost":
			return { sql: base(mean("toFloat64OrZero(s.SpanAttributes['gen_ai.usage.cost'])"), call), params: {} };
		case "latency":
			return { sql: base(mean("toFloat64(s.Duration) / 1e6"), call), params: {} };
		case "attribute":
			return { sql: base(mean("toFloat64OrZero(s.SpanAttributes[{mattr:String}])"), "mapContains(s.SpanAttributes, {mattr:String}) AND isNotNull(toFloat64OrNull(s.SpanAttributes[{mattr:String}]))"), params: { mattr: metric.attribute ?? "" } };
		case "conversion_evaluation": {
			const filtered = !!metric.evaluation;
			return {
				sql: evaluationSql(table, filtered).replace("count() AS evaluations,\n\tcountIf(evaluationData.verdict != 'yes') AS passed,", "count() AS n,\n\tcountIf(evaluationData.verdict != 'yes') AS successes,"),
				params: filtered ? { evaluation: metric.evaluation } : {},
			};
		}
	}
}

/** The aggregates of every arm of an experiment over its window. */
export async function experimentAggregates(tenantId: string, flagKey: string, metric: ExperimentMetric, window: { from: Date; to: Date }, deps: VariantDeps = {}): Promise<ArmAggregate[]> {
	if (!isFlagKey(flagKey)) return [];
	const live = liveRead(tenantId);
	const read = deps.read ?? live.read;
	const table = deps.table ?? (await live.table());
	const { sql, params } = metricSql(table, metric);
	const rows = await read(sql, { attr: flagAttribute(flagKey), from: iso(window.from), to: iso(window.to), ...params });
	return rows.map((r) => ({
		variation: String(r.variation ?? ""),
		n: num(r.n) ?? 0,
		...(r.successes !== undefined ? { successes: num(r.successes) ?? 0 } : {}),
		...(r.mean !== undefined ? { mean: num(r.mean) ?? 0, variance: num(r.variance) ?? 0 } : {}),
	}));
}
