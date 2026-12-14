// SHIELD: Shield360 Edge traffic — what went through Edge, read from its own
// request spans (service.name shield360-edge, one server span per request):
// requests, what Edge answered itself, status classes, latency and how much
// of it was the app (shield360.edge.upstream_ms) versus Edge. Per route,
// app and host. Route names, hosts, the first path segment and status codes
// only: never a URL, a header or a body.
//
// Pure and client-safe: query text and parameters, parsing and row shapes.

import { stepFor, type RuntimeWindow } from "@/lib/security/runtime-events/shared";

export const EDGE_SERVICE = "shield360-edge";
export const STATUS_CLASSES = ["2xx", "3xx", "4xx", "5xx"] as const;

export type EdgeTrafficFilters = { route?: string; app?: string; host?: string; instance?: string };

export type EdgeTrafficTotals = {
	requests: number;
	answered: number;
	byStatus: Record<(typeof STATUS_CLASSES)[number], number>;
	p50Ms: number;
	p95Ms: number;
	p99Ms: number;
	/** The app's share (upstream) and Edge's own, at p95; 0 before Edge 1.0.3. */
	upstreamP95Ms: number;
	edgeP95Ms: number;
	clients: number;
};
export type EdgeTrafficRoute = {
	route: string;
	app: string;
	requests: number;
	answered: number;
	errors4xx: number;
	errors5xx: number;
	p50Ms: number;
	p95Ms: number;
	upstreamP95Ms: number;
	edgeP95Ms: number;
	last: string;
};
export type EdgeTrafficHost = { host: string; requests: number; errors5xx: number; p95Ms: number };
export type EdgeTrafficBucket = { at: string; key: string; count: number };
export type EdgeTrafficAnswer = {
	totals: EdgeTrafficTotals;
	series: EdgeTrafficBucket[];
	routes: EdgeTrafficRoute[];
	hosts: EdgeTrafficHost[];
	paths: { value: string; count: number }[];
	clientKinds: { value: string; count: number }[];
	stepSeconds: number;
};

const TEXT = /^[^\u0000-\u001f'"\\]{1,200}$/;
const HOST = /^[A-Za-z0-9.:-]{1,253}$/;
export function parseEdgeTrafficFilters(params: URLSearchParams): EdgeTrafficFilters {
	const t = (k: string, re: RegExp) => {
		const v = params.get(k)?.trim();
		return v && re.test(v) ? v : undefined;
	};
	return { route: t("route", TEXT), app: t("app", TEXT), host: t("host", HOST), instance: t("instance", TEXT) };
}

type Built = { sql: string; params: Record<string, unknown> };
export type EdgeTrafficQueries = Record<"totals" | "series" | "routes" | "hosts" | "paths" | "clientKinds", Built>;

const sa = (key: string) => `SpanAttributes['${key}']`;
const STATUS = `toUInt16OrZero(${sa("http.response.status_code")})`;
const CLASS = `multiIf(${STATUS} >= 500, '5xx', ${STATUS} >= 400, '4xx', ${STATUS} >= 300, '3xx', '2xx')`;
const MS = "Duration / 1000000";
const UP = `toFloat64OrZero(${sa("shield360.edge.upstream_ms")})`;
const ANSWERED = `${sa("shield360.edge.answered")} = 'true'`;
const p = (q: number, expr: string) => `round(quantile(${q})(${expr}), 1)`;
// Edge's own time: the request's duration less the app's, where the app answered.
const EDGE_OWN = `quantileIf(0.95)(greatest(${MS} - ${UP}, 0), ${UP} > 0)`;

export function buildEdgeTrafficQueries(table: string, window: RuntimeWindow, f: EdgeTrafficFilters): EdgeTrafficQueries {
	const params: Record<string, unknown> = {
		start: Math.floor(window.start.getTime() / 1000),
		end: Math.ceil(window.end.getTime() / 1000),
		service: EDGE_SERVICE,
	};
	const parts = [
		"Timestamp >= toDateTime64({start:UInt64}, 9)",
		"Timestamp <= toDateTime64({end:UInt64}, 9)",
		"ServiceName = {service:String}",
		"SpanKind IN ('Server', 'SPAN_KIND_SERVER')",
	];
	if (f.route) {
		params.route = f.route;
		parts.push(`${sa("shield360.edge.route")} = {route:String}`);
	}
	if (f.app) {
		params.app = f.app;
		parts.push(`${sa("shield360.rasp.app")} = {app:String}`);
	}
	if (f.host) {
		params.host = f.host;
		parts.push(`${sa("server.address")} = {host:String}`);
	}
	if (f.instance) {
		params.instance = f.instance;
		parts.push(`if(ResourceAttributes['service.instance.id'] != '', ResourceAttributes['service.instance.id'], ResourceAttributes['host.name']) = {instance:String}`);
	}
	const where = parts.join(" AND ");
	const from = `FROM ${table}`;
	const q = (sql: string, extra: Record<string, unknown> = {}): Built => ({ sql, params: { ...params, ...extra } });
	const client = sa("shield360.edge.client.network");
	return {
		totals: q(
			`SELECT count() AS requests, countIf(${ANSWERED}) AS answered, countIf(${CLASS} = '2xx') AS s2, countIf(${CLASS} = '3xx') AS s3, countIf(${CLASS} = '4xx') AS s4, countIf(${CLASS} = '5xx') AS s5, ${p(0.5, MS)} AS p50, ${p(0.95, MS)} AS p95, ${p(0.99, MS)} AS p99, round(quantileIf(0.95)(${UP}, ${UP} > 0), 1) AS up95, round(${EDGE_OWN}, 1) AS edge95, uniqExactIf(${client}, ${client} != '') AS clients ${from} WHERE ${where}`
		),
		series: q(
			`SELECT toString(toStartOfInterval(Timestamp, toIntervalSecond({step:UInt32}))) AS at, if(${ANSWERED}, 'answered', ${CLASS}) AS key, count() AS count ${from} WHERE ${where} GROUP BY at, key ORDER BY at`,
			{ step: stepFor(window) }
		),
		routes: q(
			`SELECT ${sa("shield360.edge.route")} AS route, ${sa("shield360.rasp.app")} AS app, count() AS requests, countIf(${ANSWERED}) AS answered, countIf(${CLASS} = '4xx') AS e4, countIf(${CLASS} = '5xx') AS e5, ${p(0.5, MS)} AS p50, ${p(0.95, MS)} AS p95, round(quantileIf(0.95)(${UP}, ${UP} > 0), 1) AS up95, round(${EDGE_OWN}, 1) AS edge95, toString(max(Timestamp)) AS last ${from} WHERE ${where} GROUP BY route, app ORDER BY requests DESC LIMIT 50`
		),
		hosts: q(
			`SELECT ${sa("server.address")} AS host, count() AS requests, countIf(${CLASS} = '5xx') AS e5, ${p(0.95, MS)} AS p95 ${from} WHERE ${where} AND host != '' GROUP BY host ORDER BY requests DESC LIMIT 25`
		),
		paths: q(`SELECT ${sa("shield360.edge.path")} AS value, count() AS count ${from} WHERE ${where} AND value != '' GROUP BY value ORDER BY count DESC LIMIT 15`),
		clientKinds: q(`SELECT ${sa("shield360.edge.client.kind")} AS value, count() AS count ${from} WHERE ${where} AND value != '' GROUP BY value ORDER BY count DESC`),
	};
}

const n = (v: unknown) => {
	const x = Number(v);
	return Number.isFinite(x) ? x : 0;
};
const str = (v: unknown) => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));

export function toEdgeTraffic(r: Record<keyof EdgeTrafficQueries, Record<string, unknown>[]>, stepSeconds: number): EdgeTrafficAnswer {
	const t = r.totals[0] ?? {};
	return {
		totals: {
			requests: n(t.requests),
			answered: n(t.answered),
			byStatus: { "2xx": n(t.s2), "3xx": n(t.s3), "4xx": n(t.s4), "5xx": n(t.s5) },
			p50Ms: n(t.p50),
			p95Ms: n(t.p95),
			p99Ms: n(t.p99),
			upstreamP95Ms: n(t.up95),
			edgeP95Ms: n(t.edge95),
			clients: n(t.clients),
		},
		series: r.series.map((b) => ({ at: str(b.at), key: str(b.key), count: n(b.count) })),
		routes: r.routes.map((x) => ({
			route: str(x.route),
			app: str(x.app),
			requests: n(x.requests),
			answered: n(x.answered),
			errors4xx: n(x.e4),
			errors5xx: n(x.e5),
			p50Ms: n(x.p50),
			p95Ms: n(x.p95),
			upstreamP95Ms: n(x.up95),
			edgeP95Ms: n(x.edge95),
			last: str(x.last),
		})),
		hosts: r.hosts.map((x) => ({ host: str(x.host), requests: n(x.requests), errors5xx: n(x.e5), p95Ms: n(x.p95) })),
		paths: r.paths.map((x) => ({ value: str(x.value), count: n(x.count) })).filter((x) => x.value),
		clientKinds: r.clientKinds.map((x) => ({ value: str(x.value), count: n(x.count) })).filter((x) => x.value),
		stepSeconds,
	};
}
