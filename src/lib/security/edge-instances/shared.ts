// SHIELD: Shield360 Edge instances and live requests — every Edge that sent
// telemetry (named by service.instance.id, Edge 1.0.4+), merged with the
// instances enrolled in Shield360, and the newest requests through them.
// Read from Edge's own request spans. Route names, hosts, the first path
// segment, status codes, client networks and Edge's findings only: never a
// URL, a header or a body.
//
// Pure and client-safe: query text and parameters, parsing and row shapes.

import { EDGE_SERVICE } from "@/lib/security/edge-traffic/shared";
import type { RuntimeWindow } from "@/lib/security/runtime-events/shared";
import { LOGS_PATH } from "@/lib/platform/logs/links";

export type EdgeInstance = {
	/** service.instance.id, or the host; "" for Edge before 1.0.4. */
	name: string;
	version: string;
	pod: string;
	namespace: string;
	environment: string;
	firstSeen: string;
	lastSeen: string;
	requests: number;
	answered: number;
	errors5xx: number;
	p95Ms: number;
	routes: string[];
	/** From Shield360's enrollment, when the instance is enrolled. */
	enrolled: null | { id: string; health: string; status: string; policyVersion: string; enrolledAt: string; lastHeartbeat: string | null; blocked: number };
};

export type EdgeLiveRow = {
	time: string;
	traceId: string;
	spanId: string;
	instance: string;
	method: string;
	host: string;
	path: string;
	status: number;
	answered: boolean;
	durationMs: number;
	upstreamMs: number;
	route: string;
	app: string;
	clientNetwork: string;
	clientKind: string;
	/** Edge's findings on the request (shield360.edge.rule of its events). */
	findings: string[];
};

export type EdgeLiveFilters = { instance?: string; route?: string; host?: string; since?: Date };

type Built = { sql: string; params: Record<string, unknown> };

const sa = (k: string) => `SpanAttributes['${k}']`;
const ra = (k: string) => `ResourceAttributes['${k}']`;
const INSTANCE = `if(${ra("service.instance.id")} != '', ${ra("service.instance.id")}, ${ra("host.name")})`;
const STATUS = `toUInt16OrZero(${sa("http.response.status_code")})`;
const BASE = ["ServiceName = {service:String}", "SpanKind IN ('Server', 'SPAN_KIND_SERVER')"];

const TEXT = /^[^\u0000-\u001f'"\\]{1,200}$/;
const HOST = /^[A-Za-z0-9.:-]{1,253}$/;
export function parseEdgeLiveFilters(params: URLSearchParams, now = Date.now()): EdgeLiveFilters {
	const t = (k: string, re: RegExp) => {
		const v = params.get(k)?.trim();
		return v && re.test(v) ? v : undefined;
	};
	// Span times carry nanoseconds; Date reads milliseconds.
	const sinceRaw = params.get("since")?.trim().replace(/(\.\d{3})\d+/, "$1");
	const since = sinceRaw ? new Date(sinceRaw) : undefined;
	// Live reads look back at most an hour.
	const floor = now - 3_600_000;
	return {
		instance: t("instance", TEXT),
		route: t("route", TEXT),
		host: t("host", HOST),
		since: since && !Number.isNaN(since.getTime()) ? new Date(Math.max(since.getTime(), floor)) : new Date(now - 15 * 60_000),
	};
}

export function buildEdgeInstancesQuery(table: string, window: RuntimeWindow): Built {
	return {
		sql: `SELECT ${INSTANCE} AS name, any(${ra("service.version")}) AS version, any(${ra("k8s.pod.name")}) AS pod, any(${ra("k8s.namespace.name")}) AS namespace, any(${ra("deployment.environment")}) AS environment, toString(min(Timestamp)) AS first_seen, toString(max(Timestamp)) AS last_seen, count() AS requests, countIf(${sa("shield360.edge.answered")} = 'true') AS answered, countIf(${STATUS} >= 500) AS e5, round(quantile(0.95)(Duration / 1000000), 1) AS p95, groupUniqArray(50)(${sa("shield360.edge.route")}) AS routes FROM ${table} WHERE Timestamp >= toDateTime64({start:UInt64}, 9) AND Timestamp <= toDateTime64({end:UInt64}, 9) AND ${BASE.join(" AND ")} GROUP BY name ORDER BY last_seen DESC LIMIT 100`,
		params: { start: Math.floor(window.start.getTime() / 1000), end: Math.ceil(window.end.getTime() / 1000), service: EDGE_SERVICE },
	};
}

export const EDGE_LIVE_LIMIT = 100;

export function buildEdgeLiveQuery(table: string, f: EdgeLiveFilters, now = new Date()): Built {
	const params: Record<string, unknown> = { service: EDGE_SERVICE, since: (f.since ?? new Date(now.getTime() - 900_000)).getTime() * 1_000_000 };
	const parts = ["Timestamp > fromUnixTimestamp64Nano({since:Int64})", ...BASE];
	if (f.instance) {
		params.instance = f.instance;
		parts.push(`${INSTANCE} = {instance:String}`);
	}
	if (f.route) {
		params.route = f.route;
		parts.push(`${sa("shield360.edge.route")} = {route:String}`);
	}
	if (f.host) {
		params.host = f.host;
		parts.push(`${sa("server.address")} = {host:String}`);
	}
	const findings = `arrayFilter(x -> x != '', arrayMap(a -> a['shield360.edge.rule'], Events.Attributes))`;
	return {
		sql: `SELECT toString(Timestamp) AS time, TraceId AS trace_id, SpanId AS span_id, ${INSTANCE} AS instance, ${sa("http.request.method")} AS method, ${sa("server.address")} AS host, ${sa("shield360.edge.path")} AS path, ${STATUS} AS status, ${sa("shield360.edge.answered")} AS answered, round(Duration / 1000000, 2) AS duration_ms, toFloat64OrZero(${sa("shield360.edge.upstream_ms")}) AS upstream_ms, ${sa("shield360.edge.route")} AS route, ${sa("shield360.rasp.app")} AS app, ${sa("shield360.edge.client.network")} AS client_network, ${sa("shield360.edge.client.kind")} AS client_kind, ${findings} AS findings FROM ${table} WHERE ${parts.join(" AND ")} ORDER BY Timestamp DESC LIMIT ${EDGE_LIVE_LIMIT}`,
		params,
	};
}

const s = (v: unknown) => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));
const n = (v: unknown) => {
	const x = Number(v);
	return Number.isFinite(x) ? x : 0;
};
const arr = (v: unknown) => (Array.isArray(v) ? v.map(s).filter(Boolean) : []);

export function toEdgeInstance(r: Record<string, unknown>): EdgeInstance {
	return {
		name: s(r.name),
		version: s(r.version),
		pod: s(r.pod),
		namespace: s(r.namespace),
		environment: s(r.environment),
		firstSeen: s(r.first_seen),
		lastSeen: s(r.last_seen),
		requests: n(r.requests),
		answered: n(r.answered),
		errors5xx: n(r.e5),
		p95Ms: n(r.p95),
		routes: arr(r.routes).sort(),
		enrolled: null,
	};
}

export function toEdgeLiveRow(r: Record<string, unknown>): EdgeLiveRow {
	return {
		time: s(r.time),
		traceId: s(r.trace_id),
		spanId: s(r.span_id),
		instance: s(r.instance),
		method: s(r.method),
		host: s(r.host),
		path: s(r.path),
		status: n(r.status),
		answered: s(r.answered) === "true",
		durationMs: n(r.duration_ms),
		upstreamMs: n(r.upstream_ms),
		route: s(r.route),
		app: s(r.app),
		clientNetwork: s(r.client_network),
		clientKind: s(r.client_kind),
		findings: arr(r.findings),
	};
}

type Enrolled = { id: string; name: string; version: string; health: string; status: string; policyVersion: string; enrolledAt: string; lastSeenAt: string | null; routes: { name: string }[]; counters: { requests?: number; blocked?: number } };

/**
 * Seen and enrolled instances as one list: matched by name; an enrolled
 * instance that sent no telemetry in the range is still listed.
 */
export function mergeEdgeInstances(seen: EdgeInstance[], enrolled: Enrolled[]): EdgeInstance[] {
	const out = seen.map((i) => ({ ...i }));
	for (const e of enrolled) {
		const info = { id: e.id, health: e.health, status: e.status, policyVersion: e.policyVersion, enrolledAt: e.enrolledAt, lastHeartbeat: e.lastSeenAt, blocked: e.counters.blocked ?? 0 };
		const hit = out.find((i) => i.name === e.name);
		if (hit) hit.enrolled = info;
		else
			out.push({
				name: e.name,
				version: e.version,
				pod: "",
				namespace: "",
				environment: "",
				firstSeen: "",
				lastSeen: e.lastSeenAt ?? "",
				requests: 0,
				answered: 0,
				errors5xx: 0,
				p95Ms: 0,
				routes: e.routes.map((r) => r.name).sort(),
				enrolled: info,
			});
	}
	return out;
}

/** Edge's own logs in the log explorer, for one instance when named. */
export function edgeLogsHref(instance?: string): string {
	const params = new URLSearchParams({ services: EDGE_SERVICE });
	if (instance) params.set("q", instance);
	return `${LOGS_PATH}?${params.toString()}`;
}
