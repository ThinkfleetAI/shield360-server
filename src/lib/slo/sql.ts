import { Params } from "@/lib/infrastructure/sql";

// SHIELD: SLO reads as SQL over the environment's own trace table. Pure: each
// builder returns SQL with every chosen value (service, times, threshold) as
// a bound parameter, bounded by time on both sides and LIMITed.
//
// otel_traces is ordered by (ServiceName, SpanName, time) and partitioned by
// day, so a read of one service over a few hours touches only that service's
// recent parts. Nothing here reads more than a week of raw spans in one go:
//
//   windows   good/total over several trailing windows at once (at most
//             RECENT_MAX_MS, a few hours) — the short burn-rate windows;
//   hours     good/total per hour over at most FILL_MAX_MS — kept in
//             Postgres (SloHour), so a 28-day window is read once, a week
//             at a time, and then an hour at a time;
//   suggest   the long-range rollup (shield360_trace_rollup_1h) over 28 days
//             for a new SLO's suggested target: every span of the service,
//             so it is an estimate, and said to be one.
//
// A request is a server span or a root span — the Services (APM) page's
// definition (lib/apm/sql.ts), so an SLO counts what that page counts.

export type SliSpec = { service: string; indicator: "availability" | "latency"; latencyThresholdMs: number | null };
export type Query = { sql: string; params: Record<string, unknown> };

export const REQUEST = "(SpanKind IN ('Server', 'SPAN_KIND_SERVER') OR ParentSpanId = '')";
const ERROR_STATUS = "StatusCode IN ('Error', 'STATUS_CODE_ERROR', 'ERROR')";
const HTTP_5XX = "(toUInt16OrZero(SpanAttributes['http.response.status_code']) >= 500 OR toUInt16OrZero(SpanAttributes['http.status_code']) >= 500)";

const HOUR_MS = 3_600_000;
export const RECENT_MAX_MS = 12 * HOUR_MS;
export const FILL_MAX_MS = 7 * 24 * HOUR_MS;
export const SUGGEST_DAYS = 28;
export const SUGGEST_RAW_MS = 24 * HOUR_MS;
export const MAX_HOURS = 200;
/** Seconds a read may run. */
export const QUERY_SECONDS = 20;

/** The condition a good event meets, for an indicator. */
export function goodCondition(spec: SliSpec, p: Params): string {
	if (spec.indicator === "latency") {
		const ns = Math.round((spec.latencyThresholdMs ?? 0) * 1_000_000);
		return `toUInt64(Duration) <= ${p.add("UInt64", ns)}`;
	}
	return `NOT (${ERROR_STATUS} OR ${HTTP_5XX})`;
}

function baseWhere(spec: SliSpec, sinceMs: number, untilMs: number, p: Params, inclusiveEnd: boolean): string {
	return [
		`ServiceName = ${p.add("String", spec.service)}`,
		`Timestamp >= fromUnixTimestamp64Milli(${p.add("Int64", Math.floor(sinceMs))})`,
		`Timestamp ${inclusiveEnd ? "<=" : "<"} fromUnixTimestamp64Milli(${p.add("Int64", Math.floor(untilMs))})`,
		REQUEST,
	].join(" AND ");
}

/**
 * Good and total requests over each trailing window ending at `nowMs`, as
 * t0/g0, t1/g1… in the order given. Windows longer than `maxMs` are cut to it.
 */
export function buildWindowsQuery(table: string, spec: SliSpec, nowMs: number, windowsMs: number[], maxMs = RECENT_MAX_MS): Query {
	if (!windowsMs.length) throw new Error("No windows to read");
	const p = new Params();
	const clampedWindows = windowsMs.map((w) => Math.min(Math.max(w, 1), maxMs));
	const since = nowMs - Math.max(...clampedWindows);
	const good = goodCondition(spec, p);
	const columns = clampedWindows.map((w, i) => {
		const start = `fromUnixTimestamp64Milli(${p.add("Int64", Math.floor(nowMs - w))})`;
		return `countIf(Timestamp >= ${start}) AS t${i}, countIf(Timestamp >= ${start} AND ${good}) AS g${i}`;
	});
	const sql = [`SELECT ${columns.join(", ")}`, `FROM ${table}`, `WHERE ${baseWhere(spec, since, nowMs, p, true)}`, "LIMIT 1"].join("\n");
	return { sql, params: p.values };
}

const floorHour = (ms: number) => Math.floor(ms / HOUR_MS) * HOUR_MS;

/** Good and total requests per whole UTC hour in [from, to), at most FILL_MAX_MS. */
export function buildHoursQuery(table: string, spec: SliSpec, fromMs: number, toMs: number): Query {
	const p = new Params();
	const from = floorHour(fromMs);
	const to = Math.min(floorHour(toMs), from + FILL_MAX_MS);
	if (to <= from) throw new Error("Empty hour range");
	const good = goodCondition(spec, p);
	const sql = [
		`SELECT toUnixTimestamp(toStartOfHour(Timestamp, 'UTC')) * 1000 AS hour, count() AS total, countIf(${good}) AS good`,
		`FROM ${table}`,
		`WHERE ${baseWhere(spec, from, to, p, false)}`,
		"GROUP BY hour",
		"ORDER BY hour",
		`LIMIT ${MAX_HOURS}`,
	].join("\n");
	return { sql, params: p.values };
}

export const SUGGEST_LEVELS = [0.5, 0.9, 0.95, 0.99] as const;

/**
 * A service's spans over the last SUGGEST_DAYS from the hourly rollup: all
 * spans, errors (the span status) and duration quantiles (nanoseconds).
 */
export function buildSuggestRollupQuery(rollupTable: string, service: string, nowMs: number): Query {
	const p = new Params();
	const until = floorHour(nowMs) / 1000;
	const since = until - SUGGEST_DAYS * 86_400;
	const sql = [
		`SELECT sum(span_count) AS total, sum(error_count) AS errors,`,
		`  quantilesTDigestMerge(${SUGGEST_LEVELS.join(", ")})(duration_quantiles) AS q,`,
		`  uniqExact(toDate(hour)) AS days`,
		`FROM ${rollupTable}`,
		`WHERE hour >= toDateTime(${p.add("UInt32", since)}, 'UTC') AND hour < toDateTime(${p.add("UInt32", until)}, 'UTC')`,
		`  AND ServiceName = ${p.add("String", service)} AND is_coding_agent = 0`,
		"LIMIT 1",
	].join("\n");
	return { sql, params: p.values };
}
