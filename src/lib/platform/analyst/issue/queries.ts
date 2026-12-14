import { logTemplateSql } from "@/lib/behavior/templates";
import { LOG_SOURCE_SQL, LOG_SOURCES, MAX_LOG_SEARCH_LENGTH, type LogSource } from "@/lib/platform/logs/filters";
import { LOG_LEVEL_SQL, LOG_SEVERITY_LEVELS, type LogSeverityLevel } from "@/lib/platform/logs/severity";

// SHIELD: Investigate an issue — the structured query plans its tools run.
// The model never writes SQL: it fills a few typed fields (an app, a level, a
// source, a phrase, a window), each checked here against an allow-list or a
// shape, and every value is a bound parameter. Each query reads one
// allow-listed table of the caller's own environment database (otel_logs,
// otel_metrics_gauge; traces through the trace reader's own table), names its
// time range (the partition key), groups in ClickHouse, returns masked
// templates and counts only (never a raw log line), and is LIMITed. The
// reader runs each under max_execution_time 10 (reader.ts).

export type Plan = { sql: string; params: Record<string, unknown> };
export type Span = { from: number; to: number };

/** Raw rows are read over at most this long: wider windows read their last six hours. */
export const MAX_RAW_WINDOW_MS = 6 * 3_600_000;
export const TEMPLATE_ROWS = 15;
export const EVENT_ROWS = 25;
export const METRIC_ROWS = 20;
export const TIMELINE_BUCKETS = 12;
export const MAX_PHRASE = Math.min(120, MAX_LOG_SEARCH_LENGTH);
export const SERVER_SOURCES: readonly LogSource[] = ["system", "syslog", "file", "windows_event", "container"];

class Params {
	values: Record<string, unknown> = {};
	private n = 0;
	add(type: string, value: unknown): string {
		const name = `q${this.n++}`;
		this.values[name] = value;
		return `{${name}:${type}}`;
	}
}

const LEVEL = `(${LOG_LEVEL_SQL})`;

/** A window clipped to the last MAX_RAW_WINDOW_MS of itself. */
export function rawSpan(span: Span, max = MAX_RAW_WINDOW_MS): Span & { clipped: boolean } {
	const clipped = span.to - span.from > max;
	return { from: clipped ? span.to - max : span.from, to: span.to, clipped };
}

/** A search phrase: plain text, no control characters, clipped. Null when there is none. */
export function phraseOf(value: unknown): string | null {
	if (typeof value !== "string") return null;
	// eslint-disable-next-line no-control-regex
	const text = value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
	return text ? text.slice(0, MAX_PHRASE) : null;
}

export const levelOf = (value: unknown): LogSeverityLevel | null =>
	typeof value === "string" && (LOG_SEVERITY_LEVELS as readonly string[]).includes(value.toLowerCase()) ? (value.toLowerCase() as LogSeverityLevel) : null;

export const sourceOf = (value: unknown): LogSource | null => (typeof value === "string" && (LOG_SOURCES as readonly string[]).includes(value) ? (value as LogSource) : null);

/** Levels at or above `level`. */
function levelsFrom(level: LogSeverityLevel): LogSeverityLevel[] {
	return LOG_SEVERITY_LEVELS.slice(LOG_SEVERITY_LEVELS.indexOf(level));
}

function logWhere(p: Params, span: Span, f: LogFilter): string[] {
	const where = [
		`TimestampTime >= toDateTime(${p.add("UInt32", Math.floor(span.from / 1000))})`,
		`TimestampTime <= toDateTime(${p.add("UInt32", Math.ceil(span.to / 1000))})`,
	];
	if (f.app) where.push(`ServiceName = ${p.add("String", f.app)}`);
	if (f.minLevel) where.push(`${LEVEL} IN ${p.add("Array(String)", levelsFrom(f.minLevel))}`);
	if (f.sources?.length) where.push(`${LOG_SOURCE_SQL} IN ${p.add("Array(String)", f.sources)}`);
	if (f.excludeSources?.length) where.push(`${LOG_SOURCE_SQL} NOT IN ${p.add("Array(String)", f.excludeSources)}`);
	if (f.host) where.push(`ResourceAttributes['host.name'] = ${p.add("String", f.host)}`);
	if (f.phrase) where.push(`positionCaseInsensitive(Body, ${p.add("String", f.phrase)}) > 0`);
	return where;
}

export type LogFilter = {
	app?: string | null;
	minLevel?: LogSeverityLevel | null;
	sources?: LogSource[];
	excludeSources?: LogSource[];
	host?: string | null;
	phrase?: string | null;
};

/** Matching log lines as masked templates: level, app, source, host, count, first and last, a trace of one. */
export function logTemplatesPlan(span: Span, f: LogFilter): Plan {
	const p = new Params();
	const where = logWhere(p, span, f);
	return {
		sql: [
			`SELECT ${logTemplateSql("Body")} AS template, ${LEVEL} AS level, ServiceName AS app, ${LOG_SOURCE_SQL} AS source,`,
			`  ResourceAttributes['host.name'] AS host, count() AS n,`,
			`  toUnixTimestamp(min(TimestampTime)) AS first, toUnixTimestamp(max(TimestampTime)) AS last, any(TraceId) AS traceId`,
			`FROM otel_logs`,
			`WHERE ${where.join(" AND ")}`,
			`GROUP BY template, level, app, source, host`,
			`HAVING template != ''`,
			`ORDER BY n DESC`,
			`LIMIT ${TEMPLATE_ROWS}`,
		].join("\n"),
		params: p.values,
	};
}

/** How many matching lines in each of TIMELINE_BUCKETS slices of the window: when it started. */
export function logTimelinePlan(span: Span, f: LogFilter): Plan {
	const p = new Params();
	const where = logWhere(p, span, f);
	const bucket = Math.max(60, Math.ceil((span.to - span.from) / 1000 / TIMELINE_BUCKETS));
	return {
		sql: [
			`SELECT toUnixTimestamp(toStartOfInterval(TimestampTime, INTERVAL ${bucket} SECOND)) AS at, count() AS n, countIf(${LEVEL} IN ('error', 'fatal')) AS errors`,
			`FROM otel_logs`,
			`WHERE ${where.join(" AND ")}`,
			`GROUP BY at`,
			`ORDER BY at`,
			`LIMIT ${TIMELINE_BUCKETS + 2}`,
		].join("\n"),
		params: p.values,
	};
}

/** Kubernetes events in the window by reason and object: restarts, OOM kills, back-offs, failed probes. */
export function kubernetesEventsPlan(span: Span, f: { namespace?: string | null; object?: string | null }): Plan {
	const p = new Params();
	const R = (key: string) => `ResourceAttributes['${key}']`;
	const where = [
		`TimestampTime >= toDateTime(${p.add("UInt32", Math.floor(span.from / 1000))})`,
		`TimestampTime <= toDateTime(${p.add("UInt32", Math.ceil(span.to / 1000))})`,
		`${R("log.source")} = 'k8s_event'`,
	];
	if (f.namespace) where.push(`LogAttributes['k8s.namespace.name'] = ${p.add("String", f.namespace)}`);
	if (f.object) where.push(`positionCaseInsensitive(${R("k8s.object.name")}, ${p.add("String", f.object)}) > 0`);
	return {
		sql: [
			`SELECT LogAttributes['k8s.event.reason'] AS reason, SeverityText AS type, ${R("k8s.object.kind")} AS kind, ${R("k8s.object.name")} AS object,`,
			`  LogAttributes['k8s.namespace.name'] AS namespace, count() AS n, any(${logTemplateSql("Body")}) AS message,`,
			`  toUnixTimestamp(min(TimestampTime)) AS first, toUnixTimestamp(max(TimestampTime)) AS last`,
			`FROM otel_logs`,
			`WHERE ${where.join(" AND ")}`,
			`GROUP BY reason, type, kind, object, namespace`,
			`ORDER BY type = 'Warning' DESC, n DESC`,
			`LIMIT ${EVENT_ROWS}`,
		].join("\n"),
		params: p.values,
	};
}

/**
 * Cloud metrics (CloudWatch, Azure Monitor, Google Cloud, as the cloud
 * metrics connector writes them) in the window against the period of the
 * same length before it, by resource and metric, the biggest moves first.
 */
export function cloudMetricsPlan(span: Span, f: { service?: string | null; resource?: string | null }): Plan {
	const p = new Params();
	const length = span.to - span.from;
	const baseFrom = span.from - length;
	const from = p.add("UInt32", Math.floor(baseFrom / 1000));
	const split = p.add("UInt32", Math.floor(span.from / 1000));
	const to = p.add("UInt32", Math.ceil(span.to / 1000));
	const where = [`TimeUnix >= toDateTime(${from})`, `TimeUnix <= toDateTime(${to})`, `ResourceAttributes['cloud.provider'] != ''`, `ScopeName = 'shield360.cloud-metrics'`];
	if (f.service) where.push(`ResourceAttributes['shield360.cloud.service'] = ${p.add("String", f.service)}`);
	if (f.resource) where.push(`positionCaseInsensitive(ResourceAttributes['shield360.cloud.resource_name'], ${p.add("String", f.resource)}) > 0`);
	const inWindow = `TimeUnix >= toDateTime(${split})`;
	return {
		sql: [
			`SELECT ResourceAttributes['cloud.provider'] AS cloud, ResourceAttributes['shield360.cloud.service'] AS service,`,
			`  ResourceAttributes['shield360.cloud.resource_name'] AS resource, ResourceAttributes['cloud.region'] AS region, MetricName AS metric,`,
			`  avgIf(Value, ${inWindow}) AS avgNow, maxIf(Value, ${inWindow}) AS maxNow, avgIf(Value, NOT (${inWindow})) AS avgBefore,`,
			`  toUnixTimestamp(argMaxIf(TimeUnix, Value, ${inWindow})) AS peakAt`,
			`FROM otel_metrics_gauge`,
			`WHERE ${where.join(" AND ")}`,
			`GROUP BY cloud, service, resource, region, metric`,
			`HAVING countIf(${inWindow}) > 0`,
			`ORDER BY abs(avgNow - avgBefore) / greatest(abs(avgBefore), 1e-9) DESC`,
			`LIMIT ${METRIC_ROWS}`,
		].join("\n"),
		params: p.values,
	};
}
