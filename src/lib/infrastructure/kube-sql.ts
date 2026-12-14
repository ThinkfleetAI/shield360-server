// SHIELD: infrastructure — Kubernetes nodes and pods, and one host's, node's
// or pod's metrics, logs, traces and events, as SQL over the project's own
// OpenTelemetry tables. Pure: no imports but sql.ts, so it can be checked
// against a real ClickHouse on its own.
//
// Where the numbers come from (kubeletstats receiver, Collector Contrib
// v0.142.0, metric groups node and pod — what the Shield360 operator chart's
// systemLogs.node.kubeletStats and examples/app-monitoring/kubernetes send):
//
//   pod cpu       k8s.pod.cpu.usage            gauge, cores
//   pod memory    k8s.pod.memory.working_set   gauge, bytes
//   pod network   k8s.pod.network.io           cumulative sum, bytes, by interface and direction
//   node cpu      k8s.node.cpu.usage           gauge, cores
//   node memory   k8s.node.memory.working_set and k8s.node.memory.available, bytes
//   node disk     k8s.node.filesystem.usage and k8s.node.filesystem.capacity, bytes
//   node network  k8s.node.network.io          cumulative sum
//   host load     system.cpu.load_average.1m/5m/15m (hostmetrics load scraper)
//   host network  system.network.io            cumulative sum, by device and direction
//
// Pods carry k8s.pod.uid, k8s.pod.name and k8s.namespace.name; the node agent
// adds k8s.node.name and k8s.cluster.name. A workload name
// (k8s.deployment.name, ...) is there only when the k8sattributes processor
// ran on the metrics, so container logs (which always pass through it) are
// the second place to look.
//
// Kubernetes events come from the k8s_events receiver as logs with
// log.source = k8s_event, the involved object in k8s.object.kind and
// k8s.object.name, and the namespace and reason as log attributes.
//
// Every value a person chose is a bound parameter; fragments are fixed
// strings chosen by key. The database is the tenant boundary (one per
// project), so a read on the caller's connection reads only their data. Every
// read names its time range (the tables' partition key) and is LIMITed.

import { MAX_POINTS, MAX_WINDOW_MS, Params, type Window } from "@/lib/infrastructure/sql";
import { logOrderBy } from "@/lib/platform/logs/stream";

export type Query = { sql: string; params: Record<string, unknown> };

/** The most pods the list reads (one more tells it there were more). */
export const MAX_PODS = 500;
export const MAX_NODES = 200;
/** Logs, spans and events a detail tab shows. */
export const DETAIL_ROWS = 100;
/** The longest a detail tab reads logs, spans or events over. */
export const DETAIL_WINDOW_MS = 86_400_000;
/** The longest the workload lookup reads container logs over. */
export const WORKLOAD_LOOKUP_MS = 6 * 3_600_000;
/** Longest log body or event message returned. */
export const MAX_BODY = 2000;

const RECENT_SEC = 300;

export const POD_METRICS = { cpu: "k8s.pod.cpu.usage", memory: "k8s.pod.memory.working_set", network: "k8s.pod.network.io" } as const;
export const NODE_METRICS = {
	cpu: "k8s.node.cpu.usage",
	memory: "k8s.node.memory.working_set",
	memoryAvailable: "k8s.node.memory.available",
	disk: "k8s.node.filesystem.usage",
	diskCapacity: "k8s.node.filesystem.capacity",
	network: "k8s.node.network.io",
} as const;
export const HOST_LOAD_METRICS = ["system.cpu.load_average.1m", "system.cpu.load_average.5m", "system.cpu.load_average.15m"];
export const HOST_NETWORK_METRIC = "system.network.io";

export function clamp(w: Window, maxMs = MAX_WINDOW_MS): Window {
	return { since: new Date(Math.max(w.since.getTime(), w.until.getTime() - maxMs)), until: w.until };
}

const R = (key: string) => `ResourceAttributes['${key}']`;

function timeWhere(w: Window, p: Params, column = "TimeUnix"): string[] {
	return [
		`${column} >= fromUnixTimestamp64Milli(${p.add("Int64", w.since.getTime())})`,
		`${column} <= fromUnixTimestamp64Milli(${p.add("Int64", w.until.getTime())})`,
	];
}

/** The latest reading of one metric in a group: the average over the last five minutes, else the last one. */
function latest(metric: string, p: Params, recentFrom: string): string {
	const name = p.add("String", metric);
	return `if(countIf(MetricName = ${name} AND TimeUnix >= ${recentFrom}) > 0, avgIf(Value, MetricName = ${name} AND TimeUnix >= ${recentFrom}), argMaxIf(Value, TimeUnix, MetricName = ${name}))`;
}

const nonEmpty = (key: string) => `anyIf(${R(key)}, ${R(key)} != '')`;

/** Every pod that reported in the window, with its latest CPU and memory, newest first. */
export function buildPodsQuery(window: Window): Query {
	const p = new Params();
	const w = clamp(window);
	const recentFrom = `fromUnixTimestamp64Milli(${p.add("Int64", Math.max(w.since.getTime(), w.until.getTime() - RECENT_SEC * 1000))})`;
	const sql = [
		`SELECT if(${R("k8s.pod.uid")} != '', ${R("k8s.pod.uid")}, concat(${R("k8s.namespace.name")}, '/', ${R("k8s.pod.name")})) AS uid,`,
		`  any(${R("k8s.pod.name")}) AS pod, any(${R("k8s.namespace.name")}) AS namespace,`,
		`  ${nonEmpty("k8s.node.name")} AS node, ${nonEmpty("k8s.cluster.name")} AS cluster,`,
		`  ${nonEmpty("k8s.deployment.name")} AS deployment, ${nonEmpty("k8s.statefulset.name")} AS statefulset,`,
		`  ${nonEmpty("k8s.daemonset.name")} AS daemonset, ${nonEmpty("k8s.cronjob.name")} AS cronjob, ${nonEmpty("k8s.job.name")} AS job,`,
		`  ${latest(POD_METRICS.cpu, p, recentFrom)} AS cpuCores,`,
		`  ${latest(POD_METRICS.memory, p, recentFrom)} AS memoryBytes,`,
		`  max(TimeUnix) AS lastSeen, max(TimeUnix) >= ${recentFrom} AS reporting`,
		`FROM otel_metrics_gauge`,
		`WHERE ${[`MetricName IN ${p.add("Array(String)", [POD_METRICS.cpu, POD_METRICS.memory])}`, ...timeWhere(w, p), `${R("k8s.pod.name")} != ''`].join(" AND ")}`,
		`GROUP BY uid`,
		`ORDER BY reporting DESC, memoryBytes DESC`,
		`LIMIT ${MAX_PODS + 1}`,
	].join("\n");
	return { sql, params: p.values };
}

/** Every node that reported in the window, with its latest CPU, memory and disk. */
export function buildNodesQuery(window: Window): Query {
	const p = new Params();
	const w = clamp(window);
	const recentFrom = `fromUnixTimestamp64Milli(${p.add("Int64", Math.max(w.since.getTime(), w.until.getTime() - RECENT_SEC * 1000))})`;
	const names = [NODE_METRICS.cpu, NODE_METRICS.memory, NODE_METRICS.memoryAvailable, NODE_METRICS.disk, NODE_METRICS.diskCapacity];
	const sql = [
		`SELECT ${R("k8s.node.name")} AS node, ${nonEmpty("k8s.cluster.name")} AS cluster,`,
		`  ${latest(NODE_METRICS.cpu, p, recentFrom)} AS cpuCores,`,
		`  ${latest(NODE_METRICS.memory, p, recentFrom)} AS memoryBytes,`,
		`  ${latest(NODE_METRICS.memoryAvailable, p, recentFrom)} AS memoryAvailable,`,
		`  ${latest(NODE_METRICS.disk, p, recentFrom)} AS diskBytes,`,
		`  ${latest(NODE_METRICS.diskCapacity, p, recentFrom)} AS diskCapacity,`,
		`  max(TimeUnix) AS lastSeen, max(TimeUnix) >= ${recentFrom} AS reporting`,
		`FROM otel_metrics_gauge`,
		`WHERE ${[`MetricName IN ${p.add("Array(String)", names)}`, ...timeWhere(w, p), `${R("k8s.node.name")} != ''`].join(" AND ")}`,
		`GROUP BY node`,
		`ORDER BY node ASC`,
		`LIMIT ${MAX_NODES}`,
	].join("\n");
	return { sql, params: p.values };
}

/**
 * The workload of pods whose metrics did not name one, from their container
 * logs (the node agent's k8sattributes processor names it there). At most
 * WORKLOAD_LOOKUP_MS back, for at most MAX_PODS pods.
 */
export function buildWorkloadLookupQuery(window: Window, pods: string[]): Query {
	const p = new Params();
	const w = clamp(window, WORKLOAD_LOOKUP_MS);
	const where = [
		`TimestampTime >= toDateTime(${p.add("UInt32", Math.floor(w.since.getTime() / 1000))})`,
		`TimestampTime <= toDateTime(${p.add("UInt32", Math.ceil(w.until.getTime() / 1000))})`,
		`${R("k8s.pod.name")} IN ${p.add("Array(String)", pods.slice(0, MAX_PODS))}`,
		`(${R("k8s.deployment.name")} != '' OR ${R("k8s.statefulset.name")} != '' OR ${R("k8s.daemonset.name")} != '' OR ${R("k8s.cronjob.name")} != '' OR ${R("k8s.job.name")} != '')`,
	];
	const sql = [
		`SELECT ${R("k8s.namespace.name")} AS namespace, ${R("k8s.pod.name")} AS pod,`,
		`  ${nonEmpty("k8s.deployment.name")} AS deployment, ${nonEmpty("k8s.statefulset.name")} AS statefulset,`,
		`  ${nonEmpty("k8s.daemonset.name")} AS daemonset, ${nonEmpty("k8s.cronjob.name")} AS cronjob, ${nonEmpty("k8s.job.name")} AS job`,
		`FROM otel_logs`,
		`WHERE ${where.join(" AND ")}`,
		`GROUP BY namespace, pod`,
		`LIMIT ${MAX_PODS}`,
	].join("\n");
	return { sql, params: p.values };
}

// ── One host, node or pod ────────────────────────────────────────────────

export type Target = { kind: "host" | "node" | "pod"; name: string; namespace?: string | null };

/** The predicate that keeps rows to the target, over a table's ResourceAttributes. */
function targetWhere(t: Target, p: Params): string {
	const name = p.add("String", t.name);
	if (t.kind === "pod") return `${R("k8s.pod.name")} = ${name} AND ${R("k8s.namespace.name")} = ${p.add("String", t.namespace || "")}`;
	if (t.kind === "node") return `${R("k8s.node.name")} = ${name}`;
	// A host: the name the Infrastructure list shows (host.name, else the node's).
	return `(${R("host.name")} = ${name} OR (${R("host.name")} = '' AND ${R("k8s.node.name")} = ${name}))`;
}

/**
 * SHIELD: logs and spans for a target, including what its pods sent. Apps send
 * their own telemetry straight to Shield360 naming the pod (k8s.pod.name) or
 * only the hostname, which inside a pod is the pod's name, and never the node.
 * So a host's or node's records are also those of the pods running on it, and
 * a pod's are also those whose host.name is the pod and that name no pod.
 *
 * `services` are the pods' workload names (a Deployment's pods are
 * `<name>-<hash>-<hash>`), for apps that send nothing but service.name: their
 * records match when the service is named after the workload and carry no
 * host or pod at all. That cannot tell replicas apart, so the caller says so.
 */
function recordWhere(t: Target, p: Params, pods: string[] = [], services: string[] = []): string {
	const own = targetWhere(t, p);
	const parts = [`(${own})`];
	if (t.kind === "pod") parts.push(`(${R("host.name")} = ${p.add("String", t.name)} AND ${R("k8s.pod.name")} = '')`);
	if (t.kind !== "pod" && pods.length) {
		const names = p.add("Array(String)", pods.slice(0, MAX_PODS));
		parts.push(`${R("k8s.pod.name")} IN ${names}`, `${R("host.name")} IN ${names}`);
	}
	if (services.length) {
		parts.push(`(ServiceName IN ${p.add("Array(String)", services.slice(0, MAX_PODS))} AND ${R("host.name")} = '' AND ${R("k8s.pod.name")} = '')`);
	}
	return parts.length === 1 ? own : `(${parts.join(" OR ")})`;
}

/** SHIELD: the pods that ran on a node in the window, with their latest CPU and memory. */
export function buildNodePodsQuery(node: string, window: Window): Query {
	const p = new Params();
	const w = clamp(window, DETAIL_WINDOW_MS);
	const recentFrom = `fromUnixTimestamp64Milli(${p.add("Int64", Math.max(w.since.getTime(), w.until.getTime() - RECENT_SEC * 1000))})`;
	const sql = [
		`SELECT ${R("k8s.pod.name")} AS name, ${R("k8s.namespace.name")} AS namespace,`,
		`  ${latest(POD_METRICS.cpu, p, recentFrom)} AS cpuCores,`,
		`  ${latest(POD_METRICS.memory, p, recentFrom)} AS memoryBytes,`,
		`  max(TimeUnix) >= ${recentFrom} AS reporting`,
		`FROM otel_metrics_gauge`,
		`WHERE ${[`MetricName IN ${p.add("Array(String)", [POD_METRICS.cpu, POD_METRICS.memory])}`, ...timeWhere(w, p), `${R("k8s.node.name")} = ${p.add("String", node)}`, `${R("k8s.pod.name")} != ''`].join(" AND ")}`,
		`GROUP BY name, namespace`,
		`ORDER BY reporting DESC, namespace, name`,
		`LIMIT ${MAX_PODS}`,
	].join("\n");
	return { sql, params: p.values };
}

/**
 * A gauge over time for the target: one series per metric name (labelled by
 * `labels`), averaged in each bucket. Node and host metrics also arrive on
 * pod metrics' resources, so only the named metrics are read.
 */
export function buildGaugeSeriesQuery(t: Target, names: string[], window: Window, bucketSec: number): Query {
	const p = new Params();
	const w = clamp(window);
	const bucket = p.add("UInt32", Math.max(10, Math.floor(bucketSec)));
	const sql = [
		`SELECT toUnixTimestamp(toStartOfInterval(TimeUnix, toIntervalSecond(${bucket}))) * 1000 AS at, MetricName AS series, avg(Value) AS value`,
		`FROM otel_metrics_gauge`,
		`WHERE ${[`MetricName IN ${p.add("Array(String)", names)}`, ...timeWhere(w, p), targetWhere(t, p)].join(" AND ")}`,
		`GROUP BY at, series`,
		`ORDER BY at ASC`,
		`LIMIT ${MAX_POINTS}`,
	].join("\n");
	return { sql, params: p.values };
}

/**
 * Network bytes per second over time for the target, received and sent
 * (series "receive" and "transmit"), from a cumulative counter: the rise
 * between consecutive readings of each device, over the time between them,
 * averaged in each bucket and summed over devices. A counter reset reads as
 * no traffic for that step rather than a negative rate.
 */
export function buildNetworkSeriesQuery(t: Target, metric: string, window: Window, bucketSec: number): Query {
	const p = new Params();
	const w = clamp(window);
	const bucket = p.add("UInt32", Math.max(10, Math.floor(bucketSec)));
	const partition = `${R("k8s.pod.uid")}, ${R("host.name")}, ${R("k8s.node.name")}, Attributes['device'], Attributes['interface'], Attributes['direction']`;
	const inner = [
		`SELECT toUnixTimestamp(toStartOfInterval(TimeUnix, toIntervalSecond(${bucket}))) * 1000 AS at,`,
		`  Attributes['direction'] AS direction, concat(${R("k8s.pod.uid")}, ${R("host.name")}, '|', Attributes['device'], Attributes['interface']) AS device,`,
		`  Value - lagInFrame(Value, 1, Value) OVER step AS rise,`,
		`  dateDiff('millisecond', lagInFrame(TimeUnix, 1, TimeUnix) OVER step, TimeUnix) AS ms`,
		`FROM otel_metrics_sum`,
		`WHERE ${[`MetricName = ${p.add("String", metric)}`, ...timeWhere(w, p), targetWhere(t, p)].join(" AND ")}`,
		`WINDOW step AS (PARTITION BY ${partition} ORDER BY TimeUnix ASC ROWS BETWEEN 1 PRECEDING AND CURRENT ROW)`,
	].join("\n");
	const sql = [
		`SELECT at, series, sum(rate) AS value FROM (`,
		`  SELECT at, direction AS series, device, avg(greatest(rise, 0) / (ms / 1000)) AS rate`,
		`  FROM (${inner})`,
		`  WHERE ms > 0 AND direction IN ('receive', 'transmit')`,
		`  GROUP BY at, series, device`,
		`)`,
		`GROUP BY at, series`,
		`ORDER BY at ASC`,
		`LIMIT ${MAX_POINTS}`,
	].join("\n");
	return { sql, params: p.values };
}

function logTimeWhere(w: Window, p: Params): string[] {
	return [
		`TimestampTime >= toDateTime(${p.add("UInt32", Math.floor(w.since.getTime() / 1000))})`,
		`TimestampTime <= toDateTime(${p.add("UInt32", Math.ceil(w.until.getTime() / 1000))})`,
	];
}

/** The target's latest log lines (not Kubernetes events), newest first. At most a day back. */
export function buildDetailLogsQuery(t: Target, window: Window, pods: string[] = [], services: string[] = []): Query {
	const p = new Params();
	const w = clamp(window, DETAIL_WINDOW_MS);
	const sql = [
		`SELECT Timestamp AS at, SeverityText AS severity, ServiceName AS service, substring(Body, 1, ${MAX_BODY}) AS body, TraceId AS traceId`,
		`FROM otel_logs`,
		`WHERE ${[...logTimeWhere(w, p), recordWhere(t, p, pods, services), `${R("log.source")} != 'k8s_event'`].join(" AND ")}`,
		// SHIELD: log stream — ties keep the order the lines were written in.
		logOrderBy("desc"),
		`LIMIT ${DETAIL_ROWS}`,
	].join("\n");
	return { sql, params: p.values };
}

/**
 * The target's latest requests (server and root spans), newest first, from
 * `table` (the trace read scope's own table). At most a day back.
 */
export function buildDetailSpansQuery(table: string, t: Target, window: Window, pods: string[] = [], services: string[] = []): Query {
	const p = new Params();
	const w = clamp(window, DETAIL_WINDOW_MS);
	const sql = [
		`SELECT Timestamp AS at, TraceId AS traceId, SpanId AS spanId, ServiceName AS service, SpanName AS name, Duration / 1000000 AS durationMs,`,
		`  StatusCode IN ('Error', 'STATUS_CODE_ERROR') AS error`,
		`FROM ${table}`,
		`WHERE ${[...timeWhere(w, p, "Timestamp"), recordWhere(t, p, pods, services), `(SpanKind IN ('Server', 'SPAN_KIND_SERVER') OR ParentSpanId = '')`].join(" AND ")}`,
		`ORDER BY Timestamp DESC`,
		`LIMIT ${DETAIL_ROWS}`,
	].join("\n");
	return { sql, params: p.values };
}

/** Kubernetes events about the target (a pod, or a node — a host is looked up as the node of that name). At most a day back. */
export function buildDetailEventsQuery(t: Target, window: Window): Query {
	const p = new Params();
	const w = clamp(window, DETAIL_WINDOW_MS);
	const about =
		t.kind === "pod"
			? `${R("k8s.object.kind")} = 'Pod' AND ${R("k8s.object.name")} = ${p.add("String", t.name)} AND LogAttributes['k8s.namespace.name'] = ${p.add("String", t.namespace || "")}`
			: `${R("k8s.object.kind")} = 'Node' AND ${R("k8s.object.name")} = ${p.add("String", t.name)}`;
	const sql = [
		`SELECT Timestamp AS at, SeverityText AS type, LogAttributes['k8s.event.reason'] AS reason,`,
		`  concat(${R("k8s.object.kind")}, '/', ${R("k8s.object.name")}) AS object, substring(Body, 1, ${MAX_BODY}) AS message, LogAttributes['k8s.event.count'] AS count`,
		`FROM otel_logs`,
		`WHERE ${[...logTimeWhere(w, p), `${R("log.source")} = 'k8s_event'`, about].join(" AND ")}`,
		logOrderBy("desc"),
		`LIMIT ${DETAIL_ROWS}`,
	].join("\n");
	return { sql, params: p.values };
}
