// SHIELD: Engineering command center — the few ClickHouse reads the page adds
// beside the ones it borrows (lib/apm buildServicesQuery, lib/infrastructure
// buildCurrentQuery). Pure: each returns SQL and bound parameters.
//
// Every read is bounded by the window (a day at most, the table's sort key),
// reads a handful of columns and has a LIMIT. "__TRACES__" is replaced with the
// data source's trace table by lib/apm/read query().

import { Params } from "@/lib/infrastructure/sql";
import { DEFAULT_LOGS_TABLE } from "@/lib/platform/clickhouse/endpoint";
import { ENG_LIMITS, ENG_THRESHOLDS, type EngLogLevel } from "@/lib/command/engineering/shared";

export type Window = { since: Date; until: Date };

const DAY_MS = 86_400_000;
const REQUEST = "(SpanKind IN ('Server', 'SPAN_KIND_SERVER') OR ParentSpanId = '')";
const ERROR = "StatusCode IN ('Error', 'STATUS_CODE_ERROR')";
const MS = "Duration / 1000000";

function clamp(w: Window): Window {
	return { since: new Date(Math.max(w.since.getTime(), w.until.getTime() - DAY_MS)), until: w.until };
}

function timeWhere(w: Window, p: Params, column = "Timestamp"): string[] {
	const win = clamp(w);
	return [`${column} >= fromUnixTimestamp64Milli(${p.add("Int64", win.since.getTime())})`, `${column} <= fromUnixTimestamp64Milli(${p.add("Int64", win.until.getTime())})`];
}

/** Requests, errors and p95 over time, for every service together. */
export function trendQuery(w: Window, bucketSec: number): { sql: string; params: Record<string, unknown> } {
	const p = new Params();
	const bucket = p.add("UInt32", Math.max(10, Math.floor(bucketSec)));
	const sql = [
		`SELECT toUnixTimestamp(toStartOfInterval(Timestamp, toIntervalSecond(${bucket}))) * 1000 AS at,`,
		`  count() AS requests, countIf(${ERROR}) AS errors, quantileTDigest(0.95)(${MS}) AS p95`,
		`FROM __TRACES__`,
		`WHERE ${[...timeWhere(w, p), REQUEST].join(" AND ")}`,
		`GROUP BY at`,
		`ORDER BY at ASC`,
		`LIMIT 200`,
	].join("\n");
	return { sql, params: p.values };
}

/** The slowest endpoints (service and operation) by p95, among those with enough requests to count. */
export function slowestEndpointsQuery(w: Window): { sql: string; params: Record<string, unknown> } {
	const p = new Params();
	const min = p.add("UInt32", ENG_THRESHOLDS.endpointMinRequests);
	const sql = [
		`SELECT ServiceName AS service, SpanName AS operation, count() AS requests, countIf(${ERROR}) AS errors,`,
		`  quantilesTDigest(0.95, 0.99)(${MS}) AS latency`,
		`FROM __TRACES__`,
		`WHERE ${[...timeWhere(w, p), REQUEST, "ServiceName != ''"].join(" AND ")}`,
		`GROUP BY service, operation`,
		`HAVING requests >= ${min}`,
		`ORDER BY latency[1] DESC`,
		`LIMIT ${ENG_LIMITS.endpoints}`,
	].join("\n");
	return { sql, params: p.values };
}

/**
 * Versions that first appeared in the window: a deploy. A version already
 * running when the window opened has its first request at the window's start,
 * so it is left out by the minute of grace.
 */
export function deploysQuery(w: Window): { sql: string; params: Record<string, unknown> } {
	const p = new Params();
	const win = clamp(w);
	const after = p.add("Int64", win.since.getTime() + 60_000);
	const sql = [
		`SELECT ServiceName AS service, ResourceAttributes['service.version'] AS version,`,
		`  toUnixTimestamp64Milli(min(Timestamp)) AS firstSeen, count() AS requests, countIf(${ERROR}) AS errors`,
		`FROM __TRACES__`,
		`WHERE ${[...timeWhere(w, p), REQUEST, "ServiceName != ''"].join(" AND ")}`,
		`GROUP BY service, version`,
		`HAVING version != '' AND firstSeen >= ${after}`,
		`ORDER BY firstSeen DESC`,
		`LIMIT ${ENG_LIMITS.deploys}`,
	].join("\n");
	return { sql, params: p.values };
}

// OpenTelemetry severity numbers: WARN 13–16, ERROR 17–24. Logs that send
// only a text level are matched on it.
const ERROR_SQL = "(SeverityNumber >= 17 OR upper(SeverityText) IN ('ERROR', 'FATAL', 'CRITICAL', 'ALERT', 'EMERGENCY', 'PANIC'))";
const WARNING_SQL = "(SeverityNumber >= 13 OR upper(SeverityText) IN ('WARN', 'WARNING', 'ERROR', 'FATAL', 'CRITICAL', 'ALERT', 'EMERGENCY', 'PANIC'))";

/** Characters of a log body read; the route masks and cuts them further. */
export const LOG_SCAN_CHARS = 1024;

/**
 * The newest error (or warning and error) records, optionally of one service.
 * The row id is the one the Logs explorer gives the same record, so a row
 * opens there in its side panel.
 */
export function recentLogsQuery(w: Window, level: EngLogLevel, service: string | null): { sql: string; params: Record<string, unknown> } {
	const p = new Params();
	const win = clamp(w);
	const where = [
		`TimestampTime >= toDateTime(${p.add("UInt32", Math.floor(win.since.getTime() / 1000))})`,
		`TimestampTime <= toDateTime(${p.add("UInt32", Math.ceil(win.until.getTime() / 1000))})`,
		level === "error" ? ERROR_SQL : WARNING_SQL,
		...(service ? [`ServiceName = ${p.add("String", service)}`] : []),
	];
	const sql = [
		`SELECT toString(cityHash64(toString(Timestamp), TraceId, SpanId, SeverityText, Body)) AS row_id,`,
		`  toUnixTimestamp64Milli(Timestamp) AS ts_ms, ServiceName AS service, SeverityText AS level_text,`,
		`  if(${ERROR_SQL}, 'error', 'warning') AS level, TraceId AS trace_id, SpanId AS span_id,`,
		`  substring(Body, 1, ${LOG_SCAN_CHARS}) AS message`,
		`FROM ${DEFAULT_LOGS_TABLE}`,
		`WHERE ${where.join(" AND ")}`,
		`ORDER BY Timestamp DESC`,
		`LIMIT ${ENG_LIMITS.logs + 1}`,
	].join("\n");
	return { sql, params: p.values };
}
