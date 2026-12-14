// SHIELD: infrastructure — server, container and process metrics as SQL over
// the OpenTelemetry metric tables (otel_metrics_gauge, otel_metrics_sum) of a
// project's own ClickHouse database. Pure: no imports, so it can be checked
// against a real ClickHouse on its own.
//
// Where the numbers come from:
//
//   cpu               system.cpu.utilization. From the collector's hostmetrics
//                     receiver it is one point per core and state, so a
//                     reading is 1 - the average idle share; from the SDKs it
//                     is one point, already the busy share.
//   memory            system.memory.utilization: the "used" state's share
//                     (hostmetrics), or the one point (SDKs).
//   disk              system.filesystem.utilization: the fullest mount.
//   network           system.network.io (cumulative bytes): the rate over the
//                     window, received and sent, summed over devices.
//   container_cpu     container.cpu.utilization (docker_stats, a percent).
//   container_memory  container.memory.usage.total (docker_stats) or
//                     container.memory.working_set (kubeletstats), bytes.
//   process_cpu       process.cpu.utilization (SDKs), share of the host.
//   process_memory    process.memory.usage (SDKs), resident bytes.
//   event_loop        nodejs.eventloop.delay.p99 (TypeScript SDK), seconds.
//
// Every value a person chose — the window, the service, a host, the
// threshold — is a bound parameter ({name:Type}); fragments are fixed strings
// chosen by key. Reads are bounded: the window is at most seven days, each
// query names its metric names (the table's sort key after ServiceName) and
// the time range (its partition key), and every result is LIMITed.

export const INFRA_METRICS = ["cpu", "memory", "disk", "container_cpu", "container_memory", "process_cpu", "process_memory", "event_loop"] as const;
export type InfraMetric = (typeof INFRA_METRICS)[number];

export const isInfraMetric = (value: unknown): value is InfraMetric => typeof value === "string" && (INFRA_METRICS as readonly string[]).includes(value);

/** Metrics read as a share (0..1); the rest are bytes or seconds. */
export const SHARE_METRICS: readonly InfraMetric[] = ["cpu", "memory", "disk", "container_cpu", "process_cpu"];

// SHIELD: resource merging — the SDKs' system metrics carry host.name on each point, not the resource; it is the last fallback.
const HOST =
	"multiIf(ResourceAttributes['host.name'] != '', ResourceAttributes['host.name'], ResourceAttributes['k8s.node.name'] != '', ResourceAttributes['k8s.node.name'], Attributes['host.name'])";
const CONTAINER =
	"multiIf(ResourceAttributes['container.name'] != '', ResourceAttributes['container.name'], ResourceAttributes['k8s.pod.name'] != '', concat(ResourceAttributes['k8s.pod.name'], if(ResourceAttributes['k8s.container.name'] != '', concat('/', ResourceAttributes['k8s.container.name']), '')), '')";

type MetricSpec = { names: string[]; entity: "host" | "container"; point: string };

/** One reading per entity and timestamp. Fixed strings only. */
const SPECS: Record<InfraMetric, MetricSpec> = {
	cpu: {
		names: ["system.cpu.utilization"],
		entity: "host",
		point: "if(countIf(Attributes['state'] != '') > 0, 1 - avgIf(Value, Attributes['state'] = 'idle'), avg(Value))",
	},
	memory: {
		names: ["system.memory.utilization"],
		entity: "host",
		point: "if(countIf(Attributes['state'] != '') > 0, sumIf(Value, Attributes['state'] = 'used'), avg(Value))",
	},
	disk: { names: ["system.filesystem.utilization"], entity: "host", point: "max(Value)" },
	container_cpu: { names: ["container.cpu.utilization"], entity: "container", point: "avg(Value) / 100" },
	container_memory: { names: ["container.memory.usage.total", "container.memory.working_set"], entity: "container", point: "max(Value)" },
	process_cpu: { names: ["process.cpu.utilization"], entity: "host", point: "avg(Value)" },
	process_memory: { names: ["process.memory.usage"], entity: "host", point: "avg(Value)" },
	event_loop: { names: ["nodejs.eventloop.delay.p99"], entity: "host", point: "avg(Value)" },
};

export const metricNames = (metric: InfraMetric) => SPECS[metric].names;
export const entityOf = (metric: InfraMetric) => SPECS[metric].entity;

export class Params {
	readonly values: Record<string, unknown> = {};
	private n = 0;
	add(type: string, value: unknown): string {
		const name = `p${this.n++}`;
		this.values[name] = value;
		return `{${name}:${type}}`;
	}
}

export type InfraFilter = { service?: string | null; entity?: string | null };

export type Window = { since: Date; until: Date };

export const MAX_WINDOW_MS = 7 * 86_400_000;

function clampWindow(w: Window): Window {
	const until = w.until;
	const since = new Date(Math.max(w.since.getTime(), until.getTime() - MAX_WINDOW_MS));
	return { since, until };
}

/** The inner query: one reading per (entity, service, timestamp). */
function readings(metric: InfraMetric, w: Window, filter: InfraFilter, p: Params): string {
	const spec = SPECS[metric];
	const { since, until } = clampWindow(w);
	const entity = spec.entity === "host" ? HOST : CONTAINER;
	const where = [
		`MetricName IN ${p.add("Array(String)", spec.names)}`,
		`TimeUnix >= fromUnixTimestamp64Milli(${p.add("Int64", since.getTime())})`,
		`TimeUnix <= fromUnixTimestamp64Milli(${p.add("Int64", until.getTime())})`,
		...(filter.service ? [`ServiceName = ${p.add("String", filter.service)}`] : []),
	];
	const having = [`entity != ''`, ...(filter.entity ? [`entity = ${p.add("String", filter.entity)}`] : [])];
	return [
		`SELECT ${entity} AS entity, ServiceName AS service, TimeUnix AS t, ${spec.point} AS v`,
		`FROM otel_metrics_gauge`,
		`WHERE ${where.join(" AND ")}`,
		`GROUP BY entity, service, t`,
		`HAVING ${having.join(" AND ")}`,
	].join("\n");
}

/** The most entities a list or rule reads. */
export const MAX_ENTITIES = 200;
/** The most points a chart reads. */
export const MAX_POINTS = 20_000;

/**
 * Current state per entity: the average over the last `recentSec` seconds of
 * the window, and when it last reported. Ordered by the value, highest first.
 */
export function buildCurrentQuery(metric: InfraMetric, w: Window, filter: InfraFilter = {}, recentSec = 300): { sql: string; params: Record<string, unknown> } {
	const p = new Params();
	const inner = readings(metric, w, filter, p);
	const recentFrom = p.add("Int64", Math.max(w.since.getTime(), w.until.getTime() - recentSec * 1000));
	const sql = [
		`SELECT entity, groupUniqArray(5)(service) AS services, avgIf(v, t >= fromUnixTimestamp64Milli(${recentFrom})) AS value, max(t) AS lastSeen, count() AS samples`,
		`FROM (${inner})`,
		`GROUP BY entity`,
		`ORDER BY value DESC`,
		`LIMIT ${MAX_ENTITIES}`,
	].join("\n");
	return { sql, params: p.values };
}

/** A time series per entity, bucketed. `entities` limits it to those (at most 20). */
export function buildSeriesQuery(metric: InfraMetric, w: Window, bucketSec: number, entities: string[], filter: InfraFilter = {}): { sql: string; params: Record<string, unknown> } {
	const p = new Params();
	const inner = readings(metric, w, filter, p);
	const bucket = p.add("UInt32", Math.max(10, Math.floor(bucketSec)));
	const only = entities.length ? `WHERE entity IN ${p.add("Array(String)", entities.slice(0, 20))}` : "";
	const sql = [
		`SELECT toUnixTimestamp(toStartOfInterval(t, toIntervalSecond(${bucket}))) * 1000 AS at, entity, avg(v) AS value`,
		`FROM (${inner})`,
		only,
		`GROUP BY at, entity`,
		`ORDER BY at ASC`,
		`LIMIT ${MAX_POINTS}`,
	]
		.filter(Boolean)
		.join("\n");
	return { sql, params: p.values };
}

export type InfraAggregation = "sustained" | "avg";
export type InfraGroupBy = "entity" | "service" | "none";
export type InfraOperator = "gt" | "gte" | "lt" | "lte";

/**
 * One reading of a metric threshold rule over [now - windowSec, now]: per
 * group, the value and how many readings it rests on. "sustained" is the
 * lowest reading (for above-threshold rules) or the highest (below), so the
 * rule fires only when every reading in the window crossed the threshold —
 * "CPU above 90% for five minutes".
 */
export function buildRuleQuery(
	metric: InfraMetric,
	opts: { windowSec: number; now: Date; aggregation: InfraAggregation; operator: InfraOperator; groupBy: InfraGroupBy; filter?: InfraFilter; minSamples?: number }
): { sql: string; params: Record<string, unknown> } {
	const p = new Params();
	const inner = readings(metric, { since: new Date(opts.now.getTime() - opts.windowSec * 1000), until: opts.now }, opts.filter || {}, p);
	const agg = opts.aggregation === "avg" ? "avg(v)" : opts.operator === "lt" || opts.operator === "lte" ? "max(v)" : "min(v)";
	const groups = opts.groupBy === "entity" ? ["entity AS g0", "any(service) AS g1"] : opts.groupBy === "service" ? ["service AS g0"] : [];
	const groupBy = opts.groupBy === "entity" ? "GROUP BY g0" : opts.groupBy === "service" ? "GROUP BY g0" : "";
	const having = opts.minSamples && opts.minSamples > 0 ? `HAVING samples >= ${p.add("UInt64", opts.minSamples)}` : "";
	const sql = [
		`SELECT ${[...groups, "count() AS samples", `${agg} AS value`].join(", ")}`,
		`FROM (${inner})`,
		groupBy,
		having,
		`ORDER BY value ${opts.operator === "lt" || opts.operator === "lte" ? "ASC" : "DESC"}`,
		`LIMIT ${MAX_ENTITIES}`,
	]
		.filter(Boolean)
		.join("\n");
	return { sql, params: p.values };
}

/** Network bytes per second over the window per host: received and sent, summed over devices (cumulative counters). */
export function buildNetworkQuery(w: Window, filter: InfraFilter = {}): { sql: string; params: Record<string, unknown> } {
	const p = new Params();
	const { since, until } = clampWindow(w);
	const where = [
		`MetricName = 'system.network.io'`,
		`TimeUnix >= fromUnixTimestamp64Milli(${p.add("Int64", since.getTime())})`,
		`TimeUnix <= fromUnixTimestamp64Milli(${p.add("Int64", until.getTime())})`,
		...(filter.service ? [`ServiceName = ${p.add("String", filter.service)}`] : []),
	];
	const sql = [
		`SELECT entity, sumIf(rate, direction = 'receive') AS receiveBps, sumIf(rate, direction = 'transmit') AS transmitBps`,
		`FROM (`,
		`  SELECT ${HOST} AS entity, Attributes['device'] AS device, Attributes['direction'] AS direction,`,
		`    if(dateDiff('millisecond', min(TimeUnix), max(TimeUnix)) > 0, greatest(max(Value) - min(Value), 0) / (dateDiff('millisecond', min(TimeUnix), max(TimeUnix)) / 1000), 0) AS rate`,
		`  FROM otel_metrics_sum`,
		`  WHERE ${where.join(" AND ")}`,
		`  GROUP BY entity, device, direction`,
		`)`,
		`WHERE entity != ''`,
		`GROUP BY entity`,
		`ORDER BY receiveBps + transmitBps DESC`,
		`LIMIT ${MAX_ENTITIES}`,
	].join("\n");
	return { sql, params: p.values };
}

/**
 * The app's requests on the same time axis: per bucket, requests (server and
 * root spans), errors, and p95 latency in ms. `table` is the trace read
 * scope's own table.
 */
export function buildAppHealthQuery(table: string, w: Window, bucketSec: number, service: string | null): { sql: string; params: Record<string, unknown> } {
	const p = new Params();
	const { since, until } = clampWindow(w);
	const where = [
		`Timestamp >= fromUnixTimestamp64Milli(${p.add("Int64", since.getTime())})`,
		`Timestamp <= fromUnixTimestamp64Milli(${p.add("Int64", until.getTime())})`,
		`(SpanKind IN ('Server', 'SPAN_KIND_SERVER') OR ParentSpanId = '')`,
		...(service ? [`ServiceName = ${p.add("String", service)}`] : []),
	];
	const bucket = p.add("UInt32", Math.max(10, Math.floor(bucketSec)));
	const sql = [
		`SELECT toUnixTimestamp(toStartOfInterval(Timestamp, toIntervalSecond(${bucket}))) * 1000 AS at, count() AS requests,`,
		`  countIf(StatusCode IN ('Error', 'STATUS_CODE_ERROR')) AS errors, quantile(0.95)(Duration) / 1000000 AS p95Ms`,
		`FROM ${table}`,
		`WHERE ${where.join(" AND ")}`,
		`GROUP BY at`,
		`ORDER BY at ASC`,
		`LIMIT ${MAX_POINTS}`,
	].join("\n");
	return { sql, params: p.values };
}
