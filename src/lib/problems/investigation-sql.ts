import { Params } from "@/lib/infrastructure/sql";
import { APM_SQL } from "@/lib/apm/sql";
import { DEFAULT_LOGS_TABLE } from "@/lib/platform/clickhouse/endpoint";
import { LOG_LEVEL_SQL } from "@/lib/platform/logs/severity";
import { logTemplateSql } from "@/lib/behavior/templates";
import { SERIES_TABLE } from "@/lib/behavior/schema";
import { INVESTIGATION_LIMITS, type Period } from "@/lib/problems/investigation-shared";

// SHIELD: problem investigation — the reads behind one panel, as SQL. Pure.
// Every read names the service (otel_traces' and otel_logs' sort key leads
// with it) or the behavior engine's compact series, a window of at most a
// few hours derived from the problem (investigation-shared.ts), bound values
// only, and a LIMIT. "By period" reads split one window at the start into
// before and after in a single pass instead of reading it twice.

const { REQUEST, ERROR, MS, LATENCY, DB_SYSTEM, PEER, EXCEPTION } = APM_SQL;

export type Built = { sql: string; params: Record<string, unknown> };
/** A split window: before is [from, split), after is [split, to]. */
export type Split = { from: number; split: number; to: number };

/** No read reaches further than this from its newest point. */
export const MAX_READ_MS = 4 * 3_600_000;
export const MAX_OPERATION_ROWS = 200;
export const MAX_DEPENDENCY_ROWS = 300;
export const MAX_ERROR_ROWS = 100;
export const MAX_PATTERN_ROWS = 60;

const clampFrom = (from: number, to: number) => Math.max(from, to - MAX_READ_MS);

function window(p: Params, from: number, to: number, column = "Timestamp"): string {
	return `${column} >= fromUnixTimestamp64Milli(${p.add("Int64", clampFrom(from, to))}) AND ${column} <= fromUnixTimestamp64Milli(${p.add("Int64", to)})`;
}

const period = (p: Params, split: number, column = "Timestamp") => `if(${column} < fromUnixTimestamp64Milli(${p.add("Int64", split)}), 'before', 'after') AS period`;

/** One service's requests, errors, latency and the instances and hosts that served them, before and after. */
export function buildTotalsByPeriodQuery(table: string, w: Split, service: string): Built {
	const p = new Params();
	const sql = [
		`SELECT ${period(p, w.split)}, count() AS requests, countIf(${ERROR}) AS errors, ${LATENCY},`,
		`  groupUniqArray(50)(ResourceAttributes['service.instance.id']) AS instances,`,
		`  groupUniqArray(10)(if(ResourceAttributes['k8s.pod.name'] != '', ResourceAttributes['k8s.pod.name'], ResourceAttributes['host.name'])) AS places`,
		`FROM ${table}`,
		`WHERE ServiceName = ${p.add("String", service)} AND ${window(p, w.from, w.to)} AND ${REQUEST}`,
		`GROUP BY period`,
		`LIMIT 2`,
	].join("\n");
	return { sql, params: p.values };
}

/** One service's operations (routes, jobs), before and after. */
export function buildOperationsByPeriodQuery(table: string, w: Split, service: string): Built {
	const p = new Params();
	const sql = [
		`SELECT SpanName AS name, ${period(p, w.split)}, count() AS calls, countIf(${ERROR}) AS errors, ${LATENCY}`,
		`FROM ${table}`,
		`WHERE ServiceName = ${p.add("String", service)} AND ${window(p, w.from, w.to)} AND ${REQUEST}`,
		`GROUP BY name, period`,
		`ORDER BY calls DESC`,
		`LIMIT ${MAX_OPERATION_ROWS}`,
	].join("\n");
	return { sql, params: p.values };
}

/**
 * What a service calls (databases by system and statement, hosts by name),
 * before and after; or, for a root that is itself a database or host, the
 * services calling it (`name` is the caller).
 */
export function buildDependenciesByPeriodQuery(table: string, w: Split, filter: { service: string } | { target: string }): Built {
	const p = new Params();
	const isDependency = `(${DB_SYSTEM} != '' OR (SpanKind IN ('Client', 'SPAN_KIND_CLIENT', 'Producer', 'SPAN_KIND_PRODUCER') AND ${PEER} != ''))`;
	const where =
		"service" in filter
			? `ServiceName = ${p.add("String", filter.service)}`
			: `ServiceName != '' AND (${DB_SYSTEM} = ${p.add("String", filter.target)} OR ${PEER} = ${p.add("String", filter.target)})`;
	const name = "service" in filter ? `if(${DB_SYSTEM} != '', SpanName, '')` : "ServiceName";
	const sql = [
		`SELECT if(${DB_SYSTEM} != '', 'database', 'external') AS kind, if(${DB_SYSTEM} != '', ${DB_SYSTEM}, ${PEER}) AS target, ${name} AS name,`,
		`  ${period(p, w.split)}, count() AS calls, countIf(${ERROR}) AS errors, ${LATENCY}`,
		`FROM ${table}`,
		`WHERE ${where} AND ${window(p, w.from, w.to)} AND ${isDependency}`,
		`GROUP BY kind, target, name, period`,
		`ORDER BY calls DESC`,
		`LIMIT ${MAX_DEPENDENCY_ROWS}`,
	].join("\n");
	return { sql, params: p.values };
}

/** One service's error spans by operation and exception type, before and after, each with its latest trace. */
export function buildErrorsByPeriodQuery(table: string, w: Split, service: string): Built {
	const p = new Params();
	const sql = [
		`SELECT SpanName AS operation, ${EXCEPTION("exception.type")} AS type, ${period(p, w.split)}, count() AS count,`,
		`  argMax(TraceId, Timestamp) AS traceId, argMax(SpanId, Timestamp) AS spanId`,
		`FROM ${table}`,
		`WHERE ServiceName = ${p.add("String", service)} AND ${window(p, w.from, w.to)} AND ${ERROR}`,
		`GROUP BY operation, type, period`,
		`ORDER BY count DESC`,
		`LIMIT ${MAX_ERROR_ROWS}`,
	].join("\n");
	return { sql, params: p.values };
}

/** The slowest requests and the latest failing ones of a service in a window (optionally one operation). */
export function buildExampleTracesQuery(table: string, w: Period, service: string, operation?: string | null): Built {
	const p = new Params();
	const svc = p.add("String", service);
	const time = window(p, w.from, w.to);
	const op = operation ? ` AND SpanName = ${p.add("String", operation)}` : "";
	const cols = `TraceId AS traceId, SpanId AS spanId, SpanName AS operation, ${MS} AS ms, ${ERROR} AS error, toUnixTimestamp64Milli(Timestamp) AS at`;
	const n = INVESTIGATION_LIMITS.traces;
	const sql = [
		`(SELECT 'slow' AS sample, ${cols} FROM ${table} WHERE ServiceName = ${svc} AND ${time} AND ${REQUEST}${op} ORDER BY Duration DESC LIMIT ${n})`,
		`UNION ALL`,
		`(SELECT 'error' AS sample, ${cols} FROM ${table} WHERE ServiceName = ${svc} AND ${time} AND ${ERROR}${op} ORDER BY Timestamp DESC LIMIT ${n})`,
	].join("\n");
	return { sql, params: p.values };
}

const LEVEL = `(${LOG_LEVEL_SQL})`;
const logWindow = (from: number, to: number) => ({ from: Math.floor(clampFrom(from, to) / 1000), to: Math.ceil(to / 1000) });

/** A service's warning and error log patterns (masked in ClickHouse, never a raw line), before and after. */
export function buildPatternsByPeriodQuery(w: Split, service: string): Built {
	const t = logWindow(w.from, w.to);
	return {
		sql: `SELECT ${logTemplateSql("Body")} AS template, ${LEVEL} AS level, if(TimestampTime < toDateTime({split:UInt32}), 'before', 'after') AS period, count() AS occurrences
FROM ${DEFAULT_LOGS_TABLE}
WHERE ServiceName = {app:String} AND TimestampTime >= toDateTime({from:UInt32}) AND TimestampTime <= toDateTime({to:UInt32}) AND ${LEVEL} IN ('warn', 'error', 'fatal')
GROUP BY template, level, period
HAVING template != ''
ORDER BY occurrences DESC
LIMIT ${MAX_PATTERN_ROWS}`,
		params: { app: service, from: t.from, to: t.to, split: Math.floor(w.split / 1000) },
	};
}

/** A service's latest warning and error log lines in a window, for the log panel. */
export function buildRecentLogsQuery(w: Period, service: string): Built {
	const t = logWindow(w.from, w.to);
	return {
		sql: `SELECT toString(Timestamp) AS Timestamp, SeverityText, SeverityNumber, ServiceName, substring(Body, 1, 4000) AS Body, TraceId, SpanId, LogAttributes, ResourceAttributes
FROM ${DEFAULT_LOGS_TABLE}
WHERE ServiceName = {app:String} AND TimestampTime >= toDateTime({from:UInt32}) AND TimestampTime <= toDateTime({to:UInt32}) AND ${LEVEL} IN ('warn', 'error', 'fatal')
ORDER BY TimestampTime DESC
LIMIT ${INVESTIGATION_LIMITS.logs}`,
		params: { app: service, from: t.from, to: t.to },
	};
}

/** One behavior signal of one app, per 10-minute bucket (the engine's own compact series). */
export function buildBehaviorSeriesQuery(signal: string, entity: string, dimension: string, w: Period): Built {
	const t = logWindow(w.from, w.to);
	return {
		sql: `SELECT toUnixTimestamp(bucket_start) * 1000 AS at, value
FROM ${SERIES_TABLE} FINAL
WHERE signal = {signal:String} AND entity = {entity:String} AND dimension = {dimension:String}
	AND bucket_start >= toDateTime({from:UInt32}) AND bucket_start <= toDateTime({to:UInt32})
ORDER BY at
LIMIT ${INVESTIGATION_LIMITS.maxPoints}`,
		params: { signal, entity, dimension, from: t.from, to: t.to },
	};
}

/** A chart bucket for a window: about 60 points, at least a minute. */
export const bucketSecOf = (w: Period): number => Math.max(60, Math.ceil((w.to - w.from) / 60_000 / 60) * 60);
