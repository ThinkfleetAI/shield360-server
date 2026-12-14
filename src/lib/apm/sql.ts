// SHIELD: APM — services, their operations and what they call, as SQL over the
// project's own trace table (otel_traces). Pure: the only import is the bound
// parameter helper, so each query is checked against a real ClickHouse on its
// own (see the ClickHouse block in __tests__/lib/apm/sql.test.ts).
//
// What counts:
//   a request       a server span, or a root span (ParentSpanId = ''), so a
//                   worker's job with no incoming HTTP still counts;
//   an error        StatusCode Error (OpenTelemetry's status, set by the
//                   instrumentation for 5xx and thrown exceptions);
//   latency         the span's Duration (nanoseconds) as milliseconds, p50,
//                   p95 and p99 (quantilesTDigest: bounded memory on big days);
//   Apdex           (satisfied + tolerating / 2) / requests with satisfied at
//                   or under T and tolerating up to 4T (T = 500 ms by default);
//   a database call a span with db.system (or db.system.name);
//   an external call a client span to a host that is not a database.
//
// Every value a person chose (the window, the service) is a bound parameter;
// reads are bounded by time (a day at most for the list, a week for one
// service, which is the table's sort key) and LIMITed.

import { Params } from "@/lib/infrastructure/sql";

export type Window = { since: Date; until: Date };

export const LIST_MAX_WINDOW_MS = 86_400_000;
export const SERVICE_MAX_WINDOW_MS = 7 * 86_400_000;
export const APDEX_THRESHOLD_MS = 500;
export const MAX_SERVICES = 200;
export const MAX_OPERATIONS = 100;
export const MAX_DEPENDENCIES = 50;
export const MAX_POINTS = 2_000;

const REQUEST = "(SpanKind IN ('Server', 'SPAN_KIND_SERVER') OR ParentSpanId = '')";
const ERROR = "StatusCode IN ('Error', 'STATUS_CODE_ERROR')";
const MS = "Duration / 1000000";
const LATENCY = `quantilesTDigest(0.5, 0.95, 0.99)(${MS}) AS latency`;
/** SHIELD: a span OBI (eBPF) produced: the controller labels every OBI span. */
export const EBPF = "ResourceAttributes['shield360.telemetry.source'] = 'ebpf'";
const DB_SYSTEM = "if(SpanAttributes['db.system'] != '', SpanAttributes['db.system'], SpanAttributes['db.system.name'])";
const PEER = `multiIf(
	SpanAttributes['server.address'] != '', SpanAttributes['server.address'],
	SpanAttributes['net.peer.name'] != '', SpanAttributes['net.peer.name'],
	SpanAttributes['url.full'] != '', domain(SpanAttributes['url.full']),
	SpanAttributes['http.url'] != '', domain(SpanAttributes['http.url']),
	SpanAttributes['rpc.service'] != '', SpanAttributes['rpc.service'],
	SpanAttributes['messaging.system'] != '', SpanAttributes['messaging.system'],
	'')`;
const CLUSTER = "if(ResourceAttributes['k8s.cluster.name'] != '', ResourceAttributes['k8s.cluster.name'], 'default')";
const ENVIRONMENT = `multiIf(
	ResourceAttributes['deployment.environment'] = '', 'default',
	lower(ResourceAttributes['deployment.environment']) = 'local', 'default',
	ResourceAttributes['deployment.environment'] = 'default_environment', 'default',
	ResourceAttributes['deployment.environment'])`;

function clamp(w: Window, maxMs: number): Window {
	return { since: new Date(Math.max(w.since.getTime(), w.until.getTime() - maxMs)), until: w.until };
}

function timeWhere(w: Window, p: Params): string[] {
	return [
		`Timestamp >= fromUnixTimestamp64Milli(${p.add("Int64", w.since.getTime())})`,
		`Timestamp <= fromUnixTimestamp64Milli(${p.add("Int64", w.until.getTime())})`,
	];
}

function apdex(p: Params, thresholdMs: number): string {
	const t = p.add("Float64", thresholdMs);
	return `countIf(${MS} <= ${t}) AS satisfied, countIf(${MS} > ${t} AND ${MS} <= 4 * ${t}) AS tolerating`;
}

/** Every service with requests in the window (a day at most): volume, errors, latency, Apdex. */
export function buildServicesQuery(table: string, w: Window, thresholdMs = APDEX_THRESHOLD_MS): { sql: string; params: Record<string, unknown> } {
	const p = new Params();
	const win = clamp(w, LIST_MAX_WINDOW_MS);
	const sql = [
		`SELECT ServiceName AS service, ${ENVIRONMENT} AS environment, ${CLUSTER} AS cluster,`,
		`  count() AS requests, countIf(${ERROR}) AS errors, ${LATENCY}, ${apdex(p, thresholdMs)},`,
		`  toUnixTimestamp64Milli(max(Timestamp)) AS lastSeen,`,
		// SHIELD: eBPF request telemetry — how many of the requests OBI traced, and the runtime it saw.
		`  countIf(${EBPF}) AS ebpfRequests, anyIf(ResourceAttributes['telemetry.sdk.language'], ${EBPF}) AS ebpfRuntime`,
		`FROM ${table}`,
		`WHERE ${[...timeWhere(win, p), REQUEST, "ServiceName != ''"].join(" AND ")}`,
		`GROUP BY service, environment, cluster`,
		`ORDER BY requests DESC`,
		`LIMIT ${MAX_SERVICES}`,
	].join("\n");
	return { sql, params: p.values };
}

/**
 * SHIELD: app overview — one service's totals in a window: requests, errors,
 * latency and Apdex, in one row. The overview reads it for the window and the
 * one before it, instead of the Performance tab's series and breakdowns.
 */
export function buildServiceTotalsQuery(table: string, w: Window, service: string, thresholdMs = APDEX_THRESHOLD_MS): { sql: string; params: Record<string, unknown> } {
	const p = new Params();
	const win = clamp(w, SERVICE_MAX_WINDOW_MS);
	const sql = [
		`SELECT count() AS requests, countIf(${ERROR}) AS errors, ${LATENCY}, ${apdex(p, thresholdMs)}`,
		`FROM ${table}`,
		`WHERE ${[`ServiceName = ${p.add("String", service)}`, ...timeWhere(win, p), REQUEST].join(" AND ")}`,
	].join("\n");
	return { sql, params: p.values };
}

/** One service's requests over time: per bucket, requests, errors and latency. */
export function buildServiceSeriesQuery(table: string, w: Window, bucketSec: number, service: string): { sql: string; params: Record<string, unknown> } {
	const p = new Params();
	const win = clamp(w, SERVICE_MAX_WINDOW_MS);
	const bucket = p.add("UInt32", Math.max(10, Math.floor(bucketSec)));
	const sql = [
		`SELECT toUnixTimestamp(toStartOfInterval(Timestamp, toIntervalSecond(${bucket}))) * 1000 AS at,`,
		`  count() AS requests, countIf(${ERROR}) AS errors, ${LATENCY}`,
		`FROM ${table}`,
		`WHERE ${[`ServiceName = ${p.add("String", service)}`, ...timeWhere(win, p), REQUEST].join(" AND ")}`,
		`GROUP BY at`,
		`ORDER BY at ASC`,
		`LIMIT ${MAX_POINTS}`,
	].join("\n");
	return { sql, params: p.values };
}

/** One service's operations (route or job name): volume, errors, latency, share of time. */
export function buildOperationsQuery(table: string, w: Window, service: string, thresholdMs = APDEX_THRESHOLD_MS): { sql: string; params: Record<string, unknown> } {
	const p = new Params();
	const win = clamp(w, SERVICE_MAX_WINDOW_MS);
	const sql = [
		`SELECT SpanName AS operation, count() AS requests, countIf(${ERROR}) AS errors, ${LATENCY},`,
		`  sum(${MS}) AS totalMs, ${apdex(p, thresholdMs)}`,
		`FROM ${table}`,
		`WHERE ${[`ServiceName = ${p.add("String", service)}`, ...timeWhere(win, p), REQUEST].join(" AND ")}`,
		`GROUP BY operation`,
		`ORDER BY totalMs DESC`,
		`LIMIT ${MAX_OPERATIONS}`,
	].join("\n");
	return { sql, params: p.values };
}

/**
 * What one service calls: databases (by system and statement name) or
 * external hosts, with volume, errors and latency, the slowest in total first.
 */
export function buildDependenciesQuery(table: string, w: Window, service: string, kind: "database" | "external"): { sql: string; params: Record<string, unknown> } {
	const p = new Params();
	const win = clamp(w, SERVICE_MAX_WINDOW_MS);
	const where = [`ServiceName = ${p.add("String", service)}`, ...timeWhere(win, p)];
	const select =
		kind === "database"
			? [`${DB_SYSTEM} AS target, SpanName AS operation`, `${DB_SYSTEM} != ''`]
			: [`${PEER} AS target, '' AS operation`, `SpanKind IN ('Client', 'SPAN_KIND_CLIENT', 'Producer', 'SPAN_KIND_PRODUCER') AND ${DB_SYSTEM} = '' AND ${PEER} != ''`];
	const sql = [
		`SELECT ${select[0]}, count() AS calls, countIf(${ERROR}) AS errors, ${LATENCY}, sum(${MS}) AS totalMs`,
		`FROM ${table}`,
		`WHERE ${[...where, select[1]].join(" AND ")}`,
		`GROUP BY target, operation`,
		`ORDER BY totalMs DESC`,
		`LIMIT ${MAX_DEPENDENCIES}`,
	].join("\n");
	return { sql, params: p.values };
}

// SHIELD: APM — the service map. Who calls whom: a span of one service whose
// parent is a span of another (a join on the trace, bounded by MAP_MAX_WINDOW_MS
// on both sides), and each service's calls to databases and other hosts (its
// client spans, as on the Performance tab).

export const MAP_MAX_WINDOW_MS = 6 * 3_600_000;
export const MAX_MAP_EDGES = 500;

/** Service-to-service edges: calls, errors and p95 latency of the callee's spans. */
export function buildServiceEdgesQuery(table: string, w: Window): { sql: string; params: Record<string, unknown> } {
	const p = new Params();
	const win = clamp(w, MAP_MAX_WINDOW_MS);
	const since = p.add("Int64", win.since.getTime());
	const until = p.add("Int64", win.until.getTime());
	const time = (alias: string) => `${alias}.Timestamp >= fromUnixTimestamp64Milli(${since}) AND ${alias}.Timestamp <= fromUnixTimestamp64Milli(${until})`;
	const sql = [
		`SELECT p.ServiceName AS source, c.ServiceName AS target, count() AS calls,`,
		`  countIf(c.StatusCode IN ('Error', 'STATUS_CODE_ERROR')) AS errors, quantileTDigest(0.95)(c.Duration / 1000000) AS p95`,
		`FROM (SELECT TraceId, ParentSpanId, ServiceName, StatusCode, Duration FROM ${table} c WHERE ${time("c")} AND ParentSpanId != '') AS c`,
		`INNER JOIN (SELECT TraceId, SpanId, ServiceName FROM ${table} p WHERE ${time("p")}) AS p`,
		`  ON c.TraceId = p.TraceId AND c.ParentSpanId = p.SpanId`,
		`WHERE c.ServiceName != p.ServiceName AND c.ServiceName != '' AND p.ServiceName != ''`,
		`GROUP BY source, target`,
		`ORDER BY calls DESC`,
		`LIMIT ${MAX_MAP_EDGES}`,
	].join("\n");
	return { sql, params: p.values };
}

// SHIELD: problems — the map also names the AI providers (gen_ai.provider.name,
// or the older gen_ai.system) and MCP servers (mcp.method.name set; the server
// by mcp.server.name, else its host) a service calls, ahead of the plain host.
const AI_PROVIDER = "if(SpanAttributes['gen_ai.provider.name'] != '', SpanAttributes['gen_ai.provider.name'], SpanAttributes['gen_ai.system'])";
const MCP_SERVER = `if(SpanAttributes['mcp.server.name'] != '', SpanAttributes['mcp.server.name'], if(${PEER} != '', ${PEER}, 'mcp'))`;
const IS_MCP = "SpanAttributes['mcp.method.name'] != ''";

/** Edges from each service to the databases, MCP servers, AI providers and hosts its client spans reach. */
export function buildDependencyEdgesQuery(table: string, w: Window): { sql: string; params: Record<string, unknown> } {
	const p = new Params();
	const win = clamp(w, MAP_MAX_WINDOW_MS);
	const sql = [
		`SELECT ServiceName AS source,`,
		`  multiIf(${DB_SYSTEM} != '', ${DB_SYSTEM}, ${IS_MCP}, ${MCP_SERVER}, ${AI_PROVIDER} != '', ${AI_PROVIDER}, ${PEER}) AS target,`,
		`  multiIf(${DB_SYSTEM} != '', 'database', ${IS_MCP}, 'mcp', ${AI_PROVIDER} != '', 'ai', 'external') AS kind,`,
		`  count() AS calls, countIf(${ERROR}) AS errors, quantileTDigest(0.95)(${MS}) AS p95`,
		`FROM ${table}`,
		`WHERE ${[...timeWhere(win, p), "ServiceName != ''", `(${DB_SYSTEM} != '' OR ${IS_MCP} OR ${AI_PROVIDER} != '' OR (SpanKind IN ('Client', 'SPAN_KIND_CLIENT', 'Producer', 'SPAN_KIND_PRODUCER') AND ${PEER} != ''))`].join(" AND ")}`,
		`GROUP BY source, target, kind`,
		`ORDER BY calls DESC`,
		`LIMIT ${MAX_MAP_EDGES}`,
	].join("\n");
	return { sql, params: p.values };
}

// SHIELD: APM — the rest of one service's page: its errors grouped by what
// went wrong, how its request latency is spread, and the releases that
// started during the window (deploy markers). Same bounds as above: the
// service (the table's sort key), a week at most, LIMITed.

export const MAX_ERROR_GROUPS = 20;
export const MAX_DEPLOYS = 20;
/** Latency buckets per factor of ten (5: 1, 1.6, 2.5, 4, 6.3 ms, ...). */
export const HISTOGRAM_STEPS_PER_DECADE = 5;

const EXCEPTION = (key: string) => `arrayElement(Events.Attributes, indexOf(Events.Name, 'exception'))['${key}']`;

/** SHIELD: problem investigation — the same request, error, database, host and exception expressions, by period. */
export const APM_SQL = { REQUEST, ERROR, MS, LATENCY, DB_SYSTEM, PEER, EXCEPTION } as const;

/**
 * Error spans of one service (any kind, not only requests), grouped by
 * operation, exception type and message (the status message, else the
 * exception's), most frequent first, each with its latest trace.
 */
export function buildErrorsQuery(table: string, w: Window, service: string): { sql: string; params: Record<string, unknown> } {
	const p = new Params();
	const win = clamp(w, SERVICE_MAX_WINDOW_MS);
	const sql = [
		`SELECT SpanName AS operation, ${EXCEPTION("exception.type")} AS type,`,
		`  substring(if(StatusMessage != '', StatusMessage, ${EXCEPTION("exception.message")}), 1, 300) AS message,`,
		`  count() AS count, toUnixTimestamp64Milli(max(Timestamp)) AS lastSeen,`,
		`  argMax(TraceId, Timestamp) AS traceId, argMax(SpanId, Timestamp) AS spanId`,
		`FROM ${table}`,
		`WHERE ${[`ServiceName = ${p.add("String", service)}`, ...timeWhere(win, p), ERROR].join(" AND ")}`,
		`GROUP BY operation, type, message`,
		`ORDER BY count DESC`,
		`LIMIT ${MAX_ERROR_GROUPS}`,
	].join("\n");
	return { sql, params: p.values };
}

/**
 * One service's requests by latency, in log-spaced buckets: `bucket` is the
 * bucket's lower edge as a power of ten (bucket 2 = 100 ms), from 0.01 ms up.
 */
export function buildLatencyHistogramQuery(table: string, w: Window, service: string): { sql: string; params: Record<string, unknown> } {
	const p = new Params();
	const win = clamp(w, SERVICE_MAX_WINDOW_MS);
	const steps = p.add("Float64", HISTOGRAM_STEPS_PER_DECADE);
	const sql = [
		`SELECT floor(log10(greatest(${MS}, 0.01)) * ${steps}) / ${steps} AS bucket, count() AS requests, countIf(${ERROR}) AS errors`,
		`FROM ${table}`,
		`WHERE ${[`ServiceName = ${p.add("String", service)}`, ...timeWhere(win, p), REQUEST].join(" AND ")}`,
		`GROUP BY bucket`,
		`ORDER BY bucket ASC`,
		`LIMIT 100`,
	].join("\n");
	return { sql, params: p.values };
}

/**
 * Each version (service.version) one service ran in the window and when it
 * was first seen, with its revision when the SDK sent one. The caller keeps
 * the ones first seen after the window's start: those are deploys.
 */
export function buildDeploysQuery(table: string, w: Window, service: string): { sql: string; params: Record<string, unknown> } {
	const p = new Params();
	const win = clamp(w, SERVICE_MAX_WINDOW_MS);
	const sql = [
		`SELECT ResourceAttributes['service.version'] AS version, toUnixTimestamp64Milli(min(Timestamp)) AS firstSeen,`,
		`  anyIf(ResourceAttributes['vcs.ref.head.revision'], ResourceAttributes['vcs.ref.head.revision'] != '') AS revision`,
		`FROM ${table}`,
		`WHERE ${[`ServiceName = ${p.add("String", service)}`, ...timeWhere(win, p), REQUEST].join(" AND ")}`,
		`GROUP BY version`,
		`HAVING version != ''`,
		`ORDER BY firstSeen ASC`,
		`LIMIT ${MAX_DEPLOYS}`,
	].join("\n");
	return { sql, params: p.values };
}
