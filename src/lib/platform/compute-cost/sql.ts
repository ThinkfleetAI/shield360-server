// SHIELD: compute cost — what pods used and reserved and what nodes could
// hold, as SQL over the project's own OpenTelemetry tables. Pure: no imports
// but the shared Params, so it can be checked against a real ClickHouse alone.
//
// Where the numbers come from:
//
//   used         k8s.pod.cpu.usage (cores), k8s.pod.memory.working_set (bytes):
//                kubeletstats on the node agent, once a minute
//   reserved     k8s.container.cpu_request / memory_request, per container:
//                the k8s_cluster receiver (k8s-cluster-resources.yaml)
//   limits       k8s.container.cpu_limit / memory_limit, the same receiver
//   capacity     k8s.node.allocatable_cpu / allocatable_memory, the same receiver
//   app name     the service whose spans name the pod (k8s.pod.name, or
//                host.name: in Kubernetes a pod's hostname is its name)
//   hosts        system.cpu.time (one series per core) and system.memory.usage
//                (by state; used + free + buffered + cached is the host's
//                memory): the host collector's hostmetrics, otel_metrics_sum
//
// Each pod is read per hour so that "the larger of reserved and used" is taken
// hour by hour, not over the whole window, and each hour counts only the
// minutes the pod reported. Every value is a bound parameter; every read
// names its time range (the tables' partition key) and is LIMITed.

import { Params, type Window } from "@/lib/infrastructure/sql";
import { MAX_COMPUTE_WINDOW_MS } from "./shared";

export type Query = { sql: string; params: Record<string, unknown> };

/** The most pods and nodes one read returns (one more says there were more). */
export const MAX_COST_PODS = 2000;
export const MAX_COST_NODES = 500;
/** Pods whose app name is looked up in traces. */
export const MAX_POD_SERVICES = 5000;
/** The traces lookup reads at most the window's last day: a pod's service does not change. */
export const SERVICE_LOOKUP_MS = 86_400_000;

export const USAGE = { cpu: "k8s.pod.cpu.usage", memory: "k8s.pod.memory.working_set" } as const;
export const REQUESTS = {
	cpu: "k8s.container.cpu_request",
	memory: "k8s.container.memory_request",
	cpuLimit: "k8s.container.cpu_limit",
	memoryLimit: "k8s.container.memory_limit",
} as const;
export const CAPACITY = { cpu: "k8s.node.allocatable_cpu", memory: "k8s.node.allocatable_memory" } as const;
export const HOST = { cpu: "system.cpu.time", memory: "system.memory.usage" } as const;
/** The memory states that add up to a host's memory (hostmetrics on Linux, without the MemAvailable gate). */
export const HOST_MEMORY_STATES = ["used", "free", "buffered", "cached"];
export const MAX_COST_HOSTS = 500;
/** Services kept per pod or host from traces. */
export const MAX_SERVICES_PER_HOST = 10;

const R = (key: string) => `ResourceAttributes['${key}']`;
const nonEmpty = (key: string) => `anyIf(${R(key)}, ${R(key)} != '')`;
const POD_UID = `if(${R("k8s.pod.uid")} != '', ${R("k8s.pod.uid")}, concat(${R("k8s.namespace.name")}, '/', ${R("k8s.pod.name")}))`;

export function clampCompute(w: Window): Window {
	return { since: new Date(Math.max(w.since.getTime(), w.until.getTime() - MAX_COMPUTE_WINDOW_MS)), until: w.until };
}

function timeWhere(w: Window, p: Params, column = "TimeUnix"): string[] {
	return [
		`${column} >= fromUnixTimestamp64Milli(${p.add("Int64", w.since.getTime())})`,
		`${column} < fromUnixTimestamp64Milli(${p.add("Int64", w.until.getTime())})`,
	];
}

/** A per-hour mean of one metric; 0 for an hour it did not report in. */
const hourMean = (name: string) => `if(countIf(MetricName = ${name}) > 0, avgIf(Value, MetricName = ${name}), 0)`;
/** A per-hour mean of a per-container metric summed over the pod's containers. */
const hourSum = (name: string) =>
	`if(countIf(MetricName = ${name}) > 0, sumIf(Value, MetricName = ${name}) / uniqExactIf(toStartOfMinute(TimeUnix), MetricName = ${name}), 0)`;

/**
 * Each pod's charged and used core-hours and byte-hours in the window, with
 * its requests, limits, placement and workload. Ordered by charged CPU.
 */
export function buildPodHoursQuery(window: Window): Query {
	const p = new Params();
	const w = clampCompute(window);
	const cpu = p.add("String", USAGE.cpu);
	const mem = p.add("String", USAGE.memory);
	const cpuReq = p.add("String", REQUESTS.cpu);
	const memReq = p.add("String", REQUESTS.memory);
	const cpuLim = p.add("String", REQUESTS.cpuLimit);
	const memLim = p.add("String", REQUESTS.memoryLimit);
	const names = p.add("Array(String)", [USAGE.cpu, USAGE.memory, REQUESTS.cpu, REQUESTS.memory, REQUESTS.cpuLimit, REQUESTS.memoryLimit]);
	const inner = [
		`SELECT ${POD_UID} AS uid, toStartOfHour(TimeUnix) AS hour,`,
		`  ${nonEmpty("k8s.pod.name")} AS i_pod, ${nonEmpty("k8s.namespace.name")} AS i_namespace,`,
		`  ${nonEmpty("k8s.node.name")} AS i_node, ${nonEmpty("k8s.cluster.name")} AS i_cluster,`,
		`  ${nonEmpty("k8s.deployment.name")} AS i_deployment, ${nonEmpty("k8s.statefulset.name")} AS i_statefulset,`,
		`  ${nonEmpty("k8s.daemonset.name")} AS i_daemonset, ${nonEmpty("k8s.cronjob.name")} AS i_cronjob, ${nonEmpty("k8s.job.name")} AS i_job,`,
		`  ${hourMean(cpu)} AS i_cpuUsed, ${hourMean(mem)} AS i_memUsed,`,
		`  ${hourSum(cpuReq)} AS i_cpuReq, ${hourSum(memReq)} AS i_memReq,`,
		`  ${hourSum(cpuLim)} AS i_cpuLim, ${hourSum(memLim)} AS i_memLim,`,
		`  countIf(MetricName IN (${cpuReq}, ${memReq})) > 0 AS i_hasReq,`,
		`  least(uniqExact(toStartOfMinute(TimeUnix)) / 60, 1) AS i_hours`,
		`FROM otel_metrics_gauge`,
		`WHERE ${[`MetricName IN ${names}`, ...timeWhere(w, p), `${R("k8s.pod.name")} != ''`].join(" AND ")}`,
		`GROUP BY uid, hour`,
	].join("\n");
	const sql = [
		`SELECT uid, any(i_pod) AS pod, any(i_namespace) AS namespace, anyIf(i_node, i_node != '') AS node, anyIf(i_cluster, i_cluster != '') AS cluster,`,
		`  anyIf(i_deployment, i_deployment != '') AS deployment, anyIf(i_statefulset, i_statefulset != '') AS statefulset,`,
		`  anyIf(i_daemonset, i_daemonset != '') AS daemonset, anyIf(i_cronjob, i_cronjob != '') AS cronjob, anyIf(i_job, i_job != '') AS job,`,
		`  sum(i_hours) AS hours,`,
		`  sum(greatest(i_cpuUsed, i_cpuReq) * i_hours) AS cpuChargedHours, sum(greatest(i_memUsed, i_memReq) * i_hours) AS memChargedHours,`,
		`  sum(i_cpuUsed * i_hours) AS cpuUsedHours, sum(i_memUsed * i_hours) AS memUsedHours,`,
		`  max(i_cpuReq) AS cpuRequest, max(i_memReq) AS memRequest, max(i_cpuLim) AS cpuLimit, max(i_memLim) AS memLimit,`,
		`  max(i_hasReq) AS hasRequests`,
		`FROM (${inner})`,
		`GROUP BY uid`,
		`ORDER BY cpuChargedHours DESC`,
		`LIMIT ${MAX_COST_PODS + 1}`,
	].join("\n");
	return { sql, params: p.values };
}

/** Each pod's CPU p95 and memory median and peak over the window, for right-sizing. */
export function buildPodPercentilesQuery(window: Window): Query {
	const p = new Params();
	const w = clampCompute(window);
	const cpu = p.add("String", USAGE.cpu);
	const mem = p.add("String", USAGE.memory);
	const sql = [
		`SELECT ${POD_UID} AS uid,`,
		`  quantileTDigestIf(0.95)(Value, MetricName = ${cpu}) AS cpuP95,`,
		`  quantileTDigestIf(0.5)(Value, MetricName = ${mem}) AS memP50,`,
		`  maxIf(Value, MetricName = ${mem}) AS memMax`,
		`FROM otel_metrics_gauge`,
		`WHERE ${[`MetricName IN ${p.add("Array(String)", [USAGE.cpu, USAGE.memory])}`, ...timeWhere(w, p), `${R("k8s.pod.name")} != ''`].join(" AND ")}`,
		`GROUP BY uid`,
		`LIMIT ${MAX_COST_PODS + 1}`,
	].join("\n");
	return { sql, params: p.values };
}

/** Each node's allocatable core-hours and byte-hours in the window. */
export function buildNodeHoursQuery(window: Window): Query {
	const p = new Params();
	const w = clampCompute(window);
	const cpu = p.add("String", CAPACITY.cpu);
	const mem = p.add("String", CAPACITY.memory);
	const inner = [
		`SELECT ${R("k8s.node.name")} AS node, toStartOfHour(TimeUnix) AS hour, ${nonEmpty("k8s.cluster.name")} AS i_cluster,`,
		`  ${hourMean(cpu)} AS i_cpu, ${hourMean(mem)} AS i_mem,`,
		`  least(uniqExact(toStartOfMinute(TimeUnix)) / 60, 1) AS i_hours`,
		`FROM otel_metrics_gauge`,
		`WHERE ${[`MetricName IN ${p.add("Array(String)", [CAPACITY.cpu, CAPACITY.memory])}`, ...timeWhere(w, p), `${R("k8s.node.name")} != ''`].join(" AND ")}`,
		`GROUP BY node, hour`,
	].join("\n");
	const sql = [
		`SELECT node, anyIf(i_cluster, i_cluster != '') AS cluster, sum(i_hours) AS hours,`,
		`  sum(i_cpu * i_hours) AS cpuHours, sum(i_mem * i_hours) AS memHours, max(i_cpu) AS cpu, max(i_mem) AS mem`,
		`FROM (${inner})`,
		`GROUP BY node`,
		`ORDER BY node`,
		`LIMIT ${MAX_COST_NODES + 1}`,
	].join("\n");
	return { sql, params: p.values };
}

/** Each host's core-hours and byte-hours in the window, from the host collector. */
export function buildHostHoursQuery(window: Window): Query {
	const p = new Params();
	const w = clampCompute(window);
	const cpu = p.add("String", HOST.cpu);
	const mem = p.add("String", HOST.memory);
	const states = p.add("Array(String)", HOST_MEMORY_STATES);
	const inner = [
		`SELECT ${R("host.name")} AS host, toStartOfHour(TimeUnix) AS hour,`,
		`  uniqExactIf(Attributes['cpu'], MetricName = ${cpu}) AS i_cores,`,
		`  if(countIf(MetricName = ${mem}) > 0, sumIf(Value, MetricName = ${mem} AND has(${states}, Attributes['state'])) / uniqExactIf(toStartOfMinute(TimeUnix), MetricName = ${mem}), 0) AS i_mem,`,
		`  least(uniqExact(toStartOfMinute(TimeUnix)) / 60, 1) AS i_hours`,
		`FROM otel_metrics_sum`,
		`WHERE ${[`MetricName IN ${p.add("Array(String)", [HOST.cpu, HOST.memory])}`, ...timeWhere(w, p), `${R("host.name")} != ''`].join(" AND ")}`,
		`GROUP BY host, hour`,
	].join("\n");
	const sql = [
		`SELECT host, sum(i_hours) AS hours, sum(i_cores * i_hours) AS coreHours, sum(i_mem * i_hours) AS memHours, max(i_cores) AS cores, max(i_mem) AS mem`,
		`FROM (${inner})`,
		`GROUP BY host`,
		`ORDER BY coreHours DESC`,
		`LIMIT ${MAX_COST_HOSTS + 1}`,
	].join("\n");
	return { sql, params: p.values };
}

/** The services whose spans name each pod or host, over the window's last day. */
export function buildPodServicesQuery(window: Window): Query {
	const p = new Params();
	const w = clampCompute(window);
	const since = new Date(Math.max(w.since.getTime(), w.until.getTime() - SERVICE_LOOKUP_MS));
	const podName = `if(${R("k8s.pod.name")} != '', ${R("k8s.pod.name")}, ${R("host.name")})`;
	const sql = [
		`SELECT ${podName} AS pod, argMax(ServiceName, Timestamp) AS service, groupUniqArray(${MAX_SERVICES_PER_HOST})(ServiceName) AS services`,
		`FROM otel_traces`,
		`WHERE ${[
			`Timestamp >= fromUnixTimestamp64Milli(${p.add("Int64", since.getTime())})`,
			`Timestamp < fromUnixTimestamp64Milli(${p.add("Int64", w.until.getTime())})`,
			`ServiceName != ''`,
			`${podName} != ''`,
		].join(" AND ")}`,
		`GROUP BY pod`,
		`LIMIT ${MAX_POD_SERVICES}`,
	].join("\n");
	return { sql, params: p.values };
}

// ---- request time: how each app's cost is split by route and by customer

/**
 * The customer a span was tagged with, as SQL ("" untagged): the same
 * expression as CUSTOMER_SQL in spend/app-cost.ts (a test keeps them equal),
 * repeated here so this file stays free of server imports.
 */
export const REQUEST_CUSTOMER_SQL = `coalesce(${["SpanAttributes['shield360.customer.tenant_id']", "ResourceAttributes['shield360.customer.tenant_id']"].map((p) => `nullIf(${p}, '')`).join(", ")}, '')`;
/** A request: a server span, or a trace's root. */
const REQUEST_SPAN = "(SpanKind IN ('Server', 'SPAN_KIND_SERVER') OR ParentSpanId = '')";
const METHOD = "coalesce(nullIf(SpanAttributes['http.request.method'], ''), nullIf(SpanAttributes['http.method'], ''), '')";
/** "GET /orders/{id}" from the route template, else the span's name. */
export const REQUEST_ROUTE_SQL = `if(SpanAttributes['http.route'] != '', trim(concat(${METHOD}, ' ', SpanAttributes['http.route'])), SpanName)`;
/** Routes or customers kept per app; the rest still count in the app's total. */
export const MAX_KEYS_PER_APP = 50;
export const MAX_REQUEST_ROWS = 5000;

export type RequestSplit = "route" | "customer";

function requestWhere(w: Window, p: Params): string {
	return [
		`Timestamp >= fromUnixTimestamp64Milli(${p.add("Int64", w.since.getTime())})`,
		`Timestamp < fromUnixTimestamp64Milli(${p.add("Int64", w.until.getTime())})`,
		`ServiceName != ''`,
		REQUEST_SPAN,
	].join(" AND ");
}

/** Each app's request count and server time (nanoseconds) in the window: what a split is a share of. */
export function buildRequestTotalsQuery(window: Window): Query {
	const p = new Params();
	const w = clampCompute(window);
	const sql = [
		`SELECT ServiceName AS app, count() AS requests, sum(Duration) AS durationNs`,
		`FROM otel_traces`,
		`WHERE ${requestWhere(w, p)}`,
		`GROUP BY app`,
		`LIMIT ${MAX_REQUEST_ROWS}`,
	].join("\n");
	return { sql, params: p.values };
}

/** Each app's requests and server time by route or by customer, the largest MAX_KEYS_PER_APP per app. */
export function buildRequestSplitQuery(window: Window, by: RequestSplit): Query {
	const p = new Params();
	const w = clampCompute(window);
	const key = by === "route" ? REQUEST_ROUTE_SQL : REQUEST_CUSTOMER_SQL;
	const sql = [
		`SELECT ServiceName AS app, ${key} AS key, count() AS requests, sum(Duration) AS durationNs`,
		`FROM otel_traces`,
		`WHERE ${requestWhere(w, p)}`,
		`GROUP BY app, key`,
		`ORDER BY durationNs DESC`,
		`LIMIT ${MAX_KEYS_PER_APP} BY app`,
		`LIMIT ${MAX_REQUEST_ROWS}`,
	].join("\n");
	return { sql, params: p.values };
}

// ---- what runs at the peak: the requests in flight in a workload's highest-memory minutes

/** How far before a peak reading a request counts as in flight: one scrape interval. */
export const PEAK_LOOKBACK_MS = 60_000;
export const MAX_PEAK_KEYS = 200;
const POD_OF_SPAN = `if(${R("k8s.pod.name")} != '', ${R("k8s.pod.name")}, ${R("host.name")})`;
const PEAK_KEY = `concat(ServiceName, '\\t', ${REQUEST_ROUTE_SQL})`;

/** Each pod's highest memory readings in the window, and its median. */
export function buildPeakReadingsQuery(window: Window, pods: string[], perPod: number): Query {
	const p = new Params();
	const w = clampCompute(window);
	const mem = p.add("String", USAGE.memory);
	const names = p.add("Array(String)", pods);
	const sql = [
		`SELECT pod, toUnixTimestamp64Milli(at) AS atMs, memory, median`,
		`FROM (`,
		`  SELECT ${R("k8s.pod.name")} AS pod, TimeUnix AS at, Value AS memory,`,
		`    quantileTDigest(0.5)(Value) OVER (PARTITION BY pod) AS median`,
		`  FROM otel_metrics_gauge`,
		`  WHERE ${[`MetricName = ${mem}`, ...timeWhere(w, p), `${R("k8s.pod.name")} IN ${names}`].join(" AND ")}`,
		`)`,
		`ORDER BY memory DESC`,
		`LIMIT ${perPod} BY pod`,
		`LIMIT ${pods.length * perPod}`,
	].join("\n");
	return { sql, params: p.values };
}

/**
 * The requests running on the given pods at the given moments: started at or
 * before the moment and not finished more than PEAK_LOOKBACK_MS before it.
 */
export function buildInFlightQuery(peaks: { pod: string; atMs: number }[]): Query {
	const p = new Params();
	const times = peaks.map((x) => x.atMs);
	const since = Math.min(...times) - 6 * 3_600_000;
	const until = Math.max(...times);
	const each = peaks.map((x) => {
		const at = `fromUnixTimestamp64Milli(${p.add("Int64", x.atMs)})`;
		const from = `fromUnixTimestamp64Milli(${p.add("Int64", x.atMs - PEAK_LOOKBACK_MS)})`;
		return `(${POD_OF_SPAN} = ${p.add("String", x.pod)} AND Timestamp <= ${at} AND Timestamp + toIntervalNanosecond(Duration) >= ${from})`;
	});
	const sql = [
		`SELECT ${PEAK_KEY} AS key, count() AS requests`,
		`FROM otel_traces`,
		`WHERE ${[
			// Longest request considered: six hours before the earliest peak.
			`Timestamp >= fromUnixTimestamp64Milli(${p.add("Int64", since)})`,
			`Timestamp <= fromUnixTimestamp64Milli(${p.add("Int64", until)})`,
			`${POD_OF_SPAN} IN ${p.add("Array(String)", Array.from(new Set(peaks.map((x) => x.pod))))}`,
			REQUEST_SPAN,
			`(${each.join(" OR ")})`,
		].join(" AND ")}`,
		`GROUP BY key`,
		`ORDER BY requests DESC`,
		`LIMIT ${MAX_PEAK_KEYS}`,
	].join("\n");
	return { sql, params: p.values };
}

/** The same pods' requests over the whole window: what is usual for them. */
export function buildUsualRequestsQuery(window: Window, pods: string[]): Query {
	const p = new Params();
	const w = clampCompute(window);
	const sql = [
		`SELECT ${PEAK_KEY} AS key, count() AS requests`,
		`FROM otel_traces`,
		`WHERE ${[
			`Timestamp >= fromUnixTimestamp64Milli(${p.add("Int64", w.since.getTime())})`,
			`Timestamp < fromUnixTimestamp64Milli(${p.add("Int64", w.until.getTime())})`,
			`${POD_OF_SPAN} IN ${p.add("Array(String)", pods)}`,
			REQUEST_SPAN,
		].join(" AND ")}`,
		`GROUP BY key`,
		`ORDER BY requests DESC`,
		`LIMIT ${MAX_PEAK_KEYS}`,
	].join("\n");
	return { sql, params: p.values };
}
