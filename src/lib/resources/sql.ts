// SHIELD: resource merging — the resource-attribute fragments that describe a
// host, node or pod, as SQL over the project's own OpenTelemetry tables. Pure:
// no imports but the infrastructure SQL helpers, so it can be checked against
// a real ClickHouse on its own.
//
// A fragment is one distinct set of resource attributes and the records that
// carried it: what one source says about the resource. Only the attributes in
// FRAGMENT_KEYS are read, never the whole resource map, so what a sender put
// in other attributes (command lines, tokens) never leaves the database.
//
// Bounds: metrics are read over FRAGMENT_WINDOW_MS.metrics (every reporting
// source sends metrics at least once a minute), logs and traces over an hour;
// every read names its table's time column (the partition key), groups to at
// most MAX_FRAGMENTS rows and is LIMITed. Every value a person chose (a name,
// a namespace, an id) is a bound parameter. The database is the tenant
// boundary (one per project), so a read on the caller's connection reads only
// their data.

import { Params, type Window } from "@/lib/infrastructure/sql";

export type Query = { sql: string; params: Record<string, unknown> };

/** The resource attributes a fragment reads: identity, place, and the markers that say which source sent it. */
export const FRAGMENT_KEYS = [
	"service.name",
	"service.namespace",
	"service.version",
	"deployment.environment",
	"host.id",
	"host.name",
	"host.type",
	"host.arch",
	"os.type",
	"cloud.provider",
	"cloud.platform",
	"cloud.region",
	"cloud.availability_zone",
	"cloud.account.id",
	"cloud.resource_id",
	"k8s.cluster.name",
	"k8s.cluster.uid",
	"k8s.node.name",
	"k8s.node.uid",
	"k8s.namespace.name",
	"k8s.pod.name",
	"k8s.pod.uid",
	"k8s.deployment.name",
	"k8s.statefulset.name",
	"k8s.daemonset.name",
	"container.id",
	"container.name",
	"container.image.name",
	"faas.name",
	"faas.id",
	"faas.instance",
	"telemetry.sdk.name",
	"telemetry.sdk.language",
	"telemetry.distro.name",
	"shield360.telemetry.source",
	"shield360.source",
	"shield360.collector.id",
	"log.source",
] as const;

export const FRAGMENT_TABLES = ["metrics", "logs", "traces"] as const;
export type FragmentTable = (typeof FRAGMENT_TABLES)[number];

/** How far back each table is read. */
export const FRAGMENT_WINDOW_MS: Record<FragmentTable, number> = { metrics: 15 * 60_000, logs: 3_600_000, traces: 3_600_000 };
/** The most fragments one read returns. */
export const MAX_FRAGMENTS = 50;
/** The most identifiers (names, ids) one read matches. */
export const MAX_MATCH_VALUES = 10;
/** The most host fragments the Infrastructure list's identity read returns. */
export const MAX_LIST_FRAGMENTS = 1000;

/** What a read matches: any of these. Names are host.name or k8s.node.name; a pod is its namespace and name. */
export type Match = {
	hostNames?: string[];
	nodeNames?: string[];
	hostIds?: string[];
	nodeUids?: string[];
	pods?: { namespace: string; name: string }[];
};

const R = (key: string) => `ResourceAttributes['${key}']`;

/** The host name of a metric point: the resource's, else the node's, else the point's own (the SDKs' system metrics carry it there). */
export const METRIC_HOST_SQL = `multiIf(${R("host.name")} != '', ${R("host.name")}, ${R("k8s.node.name")} != '', ${R("k8s.node.name")}, Attributes['host.name'])`;

const TIME: Record<FragmentTable, { column: string; bound: (p: Params, ms: number, up: boolean) => string }> = {
	metrics: { column: "TimeUnix", bound: (p, ms) => `fromUnixTimestamp64Milli(${p.add("Int64", ms)})` },
	traces: { column: "Timestamp", bound: (p, ms) => `fromUnixTimestamp64Milli(${p.add("Int64", ms)})` },
	logs: { column: "TimestampTime", bound: (p, ms, up) => `toDateTime(${p.add("UInt32", up ? Math.ceil(ms / 1000) : Math.floor(ms / 1000))})` },
};

const take = (values: readonly string[] | undefined) => Array.from(new Set((values || []).filter((v) => typeof v === "string" && v !== ""))).slice(0, MAX_MATCH_VALUES);

/** The predicate for `m` (null when it matches nothing). */
export function matchWhere(table: FragmentTable, m: Match, p: Params): string | null {
	const parts: string[] = [];
	const hostNames = take(m.hostNames);
	if (hostNames.length) {
		const names = p.add("Array(String)", hostNames);
		parts.push(`${R("host.name")} IN ${names}`, `(${R("host.name")} = '' AND ${R("k8s.node.name")} IN ${names})`);
		if (table === "metrics") parts.push(`(${R("host.name")} = '' AND ${R("k8s.node.name")} = '' AND Attributes['host.name'] IN ${names})`);
	}
	const nodeNames = take(m.nodeNames);
	if (nodeNames.length) parts.push(`${R("k8s.node.name")} IN ${p.add("Array(String)", nodeNames)}`);
	const hostIds = take(m.hostIds);
	if (hostIds.length) parts.push(`${R("host.id")} IN ${p.add("Array(String)", hostIds)}`);
	const nodeUids = take(m.nodeUids);
	if (nodeUids.length) parts.push(`${R("k8s.node.uid")} IN ${p.add("Array(String)", nodeUids)}`);
	for (const pod of (m.pods || []).slice(0, MAX_MATCH_VALUES)) {
		if (!pod.name || !pod.namespace) continue;
		parts.push(`(${R("k8s.pod.name")} = ${p.add("String", pod.name)} AND ${R("k8s.namespace.name")} = ${p.add("String", pod.namespace)})`);
	}
	return parts.length ? `(${parts.join(" OR ")})` : null;
}

/** The window a table is read over: its own span at most, ending where `w` ends. */
export function fragmentWindow(table: FragmentTable, w: Window): Window {
	return { since: new Date(Math.max(w.since.getTime(), w.until.getTime() - FRAGMENT_WINDOW_MS[table])), until: w.until };
}

function columns(table: FragmentTable): string[] {
	return FRAGMENT_KEYS.map((k) => (k === "host.name" && table === "metrics" ? `${METRIC_HOST_SQL} AS \`${k}\`` : `${R(k)} AS \`${k}\``));
}

/**
 * The distinct fragments in `tableName` (the table of `table`'s kind; a trace
 * read scope names its own) that `m` matches: each with the instrumentation
 * scopes it came through, how many records, and when it last reported.
 * Null when `m` matches nothing.
 */
export function buildFragmentsQuery(table: FragmentTable, tableName: string, window: Window, m: Match): Query | null {
	const p = new Params();
	const match = matchWhere(table, m, p);
	if (!match) return null;
	const w = fragmentWindow(table, window);
	const time = TIME[table];
	const keys = FRAGMENT_KEYS.map((k) => `\`${k}\``);
	const sql = [
		`SELECT ${columns(table).join(", ")},`,
		`  groupUniqArray(5)(ScopeName) AS scopes, count() AS n, max(${time.column}) AS lastSeen`,
		`FROM ${tableName}`,
		`WHERE ${[`${time.column} >= ${time.bound(p, w.since.getTime(), false)}`, `${time.column} <= ${time.bound(p, w.until.getTime(), true)}`, match].join(" AND ")}`,
		`GROUP BY ${keys.join(", ")}`,
		`ORDER BY lastSeen DESC`,
		`LIMIT ${MAX_FRAGMENTS}`,
	].join("\n");
	return { sql, params: p.values };
}

/** The host identity attributes the Infrastructure list reads beside each host name. */
export const HOST_IDENTITY_KEYS = [
	"host.id",
	"host.name",
	"k8s.node.uid",
	"k8s.node.name",
	"k8s.cluster.uid",
	"k8s.cluster.name",
	"cloud.provider",
	"cloud.account.id",
	"telemetry.sdk.name",
	"shield360.telemetry.source",
	"shield360.collector.id",
] as const;

/**
 * The host identity of every host name the Infrastructure list shows, over
 * the last FRAGMENT_WINDOW_MS.metrics of `window`: one row per host name and
 * distinct identity, from the same host metrics the list reads (`metricNames`,
 * the table's sort key after ServiceName).
 */
export function buildHostIdentityQuery(window: Window, metricNames: readonly string[]): Query {
	const p = new Params();
	const w = fragmentWindow("metrics", window);
	const cols = HOST_IDENTITY_KEYS.map((k) => (k === "host.name" ? `${METRIC_HOST_SQL} AS \`${k}\`` : `${R(k)} AS \`${k}\``));
	const sql = [
		`SELECT ${METRIC_HOST_SQL} AS entity, ${cols.join(", ")},`,
		`  groupUniqArray(5)(ScopeName) AS scopes, max(TimeUnix) AS lastSeen`,
		`FROM otel_metrics_gauge`,
		`WHERE ${[
			`MetricName IN ${p.add("Array(String)", [...metricNames])}`,
			`TimeUnix >= fromUnixTimestamp64Milli(${p.add("Int64", w.since.getTime())})`,
			`TimeUnix <= fromUnixTimestamp64Milli(${p.add("Int64", w.until.getTime())})`,
		].join(" AND ")}`,
		`GROUP BY entity, ${HOST_IDENTITY_KEYS.map((k) => `\`${k}\``).join(", ")}`,
		`HAVING entity != ''`,
		`ORDER BY lastSeen DESC`,
		`LIMIT ${MAX_LIST_FRAGMENTS}`,
	].join("\n");
	return { sql, params: p.values };
}
