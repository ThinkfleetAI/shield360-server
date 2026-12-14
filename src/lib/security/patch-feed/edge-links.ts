import { cached } from "@/lib/platform/command-center/cache";
import { EDGE_SERVICE } from "@/lib/security/edge-traffic/shared";
import { TRAFFIC_WINDOW_MS } from "@/lib/security/rules/traffic";

// SHIELD: virtual patching — which services each Edge route serves, from
// traces. Edge passes its traceparent upstream, so the first server span of
// an app in an Edge request's trace is the service Edge forwarded it to (the
// live map reads it the same way, lib/security/live/read.ts appSpansQuery).
//
// Edge names its apps by product (`base316` serves the routes base316-api,
// base316-app, ...), while SDKs and code scans name services (`base316-api`,
// `base316-saas`). Without this link no service has an Edge route, and every
// Known CVEs row said "Not behind Edge" for apps Edge does serve.
//
// One bounded read of the environment's own traces table (the database is the
// tenant boundary, lib/platform/traces/clickhouse-read.ts) over the rules
// engine's traffic window: the newest EDGE_LINK_TRACES_PER_ROUTE Edge requests
// of each route (at most EDGE_LINK_MAX_TRACES), then the first non-Edge server
// span of each of those traces. Every value is a bound parameter. Cached per
// environment for EDGE_LINK_CACHE_MS. The traces client is loaded on the
// first read, so the pure parts stay importable anywhere.

export const EDGE_LINK_TRACES_PER_ROUTE = 20;
export const EDGE_LINK_MAX_TRACES = 4000;
export const EDGE_LINK_MAX_ROWS = 2000;
export const EDGE_LINK_CACHE_MS = 5 * 60 * 1000;
/** Routes kept per service, as appRoutesOf keeps per app. */
const MAX_ROUTES_PER_APP = 64;

export type EdgeServiceLink = { route: string; service: string; traces: number };
type Built = { sql: string; params: Record<string, unknown> };

const SERVER = "SpanKind IN ('Server', 'SPAN_KIND_SERVER')";
const WINDOW = "Timestamp >= toDateTime64({start:UInt64}, 9) AND Timestamp <= toDateTime64({end:UInt64}, 9)";
const ROUTE = "SpanAttributes['shield360.edge.route']";

/** The (route, service) pairs seen in the traces of Edge requests over the window ending at `end`. */
export function edgeServiceLinksQuery(table: string, end: Date, windowMs: number = TRAFFIC_WINDOW_MS): Built {
	return {
		sql: `SELECT route, service, count() AS traces FROM (
			SELECT TraceId, anyIf(${ROUTE}, ServiceName = {service:String}) AS route,
				argMinIf(ServiceName, Timestamp, ServiceName != {service:String}) AS service
			FROM ${table}
			WHERE ${WINDOW} AND ${SERVER} AND TraceId IN (
				SELECT TraceId FROM ${table}
				WHERE ${WINDOW} AND ServiceName = {service:String} AND ${SERVER} AND ${ROUTE} != ''
				ORDER BY Timestamp DESC LIMIT ${EDGE_LINK_TRACES_PER_ROUTE} BY ${ROUTE} LIMIT ${EDGE_LINK_MAX_TRACES}
			)
			GROUP BY TraceId
		) WHERE route != '' AND service != '' AND service != {service:String}
		GROUP BY route, service ORDER BY traces DESC, route, service LIMIT ${EDGE_LINK_MAX_ROWS}`,
		params: { start: Math.floor((end.getTime() - windowMs) / 1000), end: Math.ceil(end.getTime() / 1000), service: EDGE_SERVICE },
	};
}

const str = (v: unknown) => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));

/** Query rows as links; rows without a route or service, and Edge itself, are left out. */
export function linksOf(rows: Record<string, unknown>[]): EdgeServiceLink[] {
	return rows
		.map((r) => ({ route: str(r.route), service: str(r.service), traces: Number(r.traces) || 0 }))
		.filter((l) => l.route && l.service && l.service !== EDGE_SERVICE && l.traces > 0);
}

/** Edge's app routes with each linked service's routes added (a service named like an Edge app gets both). Never removes a route. */
export function withServiceRoutes(appRoutes: Record<string, string[]>, links: EdgeServiceLink[]): Record<string, string[]> {
	if (!links.length) return appRoutes;
	const out = new Map<string, Set<string>>(Object.entries(appRoutes).map(([app, routes]) => [app, new Set(routes)]));
	for (const l of links) {
		const set = out.get(l.service) ?? new Set<string>();
		set.add(l.route);
		out.set(l.service, set);
	}
	return Object.fromEntries(Array.from(out.entries()).map(([app, routes]) => [app, Array.from(routes).sort().slice(0, MAX_ROUTES_PER_APP)]));
}

/**
 * Each Edge route also serves the workload or service named exactly like it
 * (route base316-api forwards to the base316-api service): the link for apps
 * whose SDK does not continue Edge's trace. Never removes a route.
 */
export function withSameNameRoutes(appRoutes: Record<string, string[]>, routeNames: Iterable<string>): Record<string, string[]> {
	return withServiceRoutes(
		appRoutes,
		Array.from(routeNames)
			.filter(Boolean)
			.map((route) => ({ route, service: route, traces: 1 }))
	);
}

// SHIELD: app identity — two more reads for lib/security/app-aliases.ts, over
// a short window and bounded like the one above, every value a bound parameter.

/** How far back the host links and route apps look: an hour of requests names every live route. */
export const EDGE_HOST_LINK_WINDOW_MS = 60 * 60 * 1000;
const HOST = (attr: string) => `lower(splitByChar(':', SpanAttributes['${attr}'])[1])`;
/** The host an app server span answered: the newer semantic convention first. */
const APP_HOST = `multiIf(SpanAttributes['server.address'] != '', ${HOST("server.address")}, SpanAttributes['http.host'] != '', ${HOST("http.host")}, ${HOST("net.host.name")})`;

/** The Edge app name each route's requests carried (shield360.rasp.app) over the window ending at `end`. */
export function edgeRouteAppsQuery(table: string, end: Date, windowMs: number = TRAFFIC_WINDOW_MS): Built {
	return {
		sql: `SELECT ${ROUTE} AS route, SpanAttributes['shield360.rasp.app'] AS app, count() AS traces
			FROM ${table}
			WHERE ${WINDOW} AND ServiceName = {service:String} AND ${SERVER} AND ${ROUTE} != ''
			GROUP BY route, app ORDER BY traces DESC LIMIT ${EDGE_LINK_MAX_ROWS}`,
		params: { start: Math.floor((end.getTime() - windowMs) / 1000), end: Math.ceil(end.getTime() / 1000), service: EDGE_SERVICE },
	};
}

/**
 * The (route, service) pairs whose requests share a host: the hosts each Edge
 * route served, joined to the hosts the services' own server spans answered.
 * For apps whose spans do not continue Edge's trace.
 */
export function edgeHostLinksQuery(table: string, end: Date, windowMs: number = EDGE_HOST_LINK_WINDOW_MS): Built {
	return {
		sql: `SELECT e.route AS route, s.service AS service, s.spans AS traces FROM (
			SELECT DISTINCT ${ROUTE} AS route, ${HOST("server.address")} AS host FROM ${table}
			WHERE ${WINDOW} AND ServiceName = {service:String} AND ${SERVER} AND ${ROUTE} != '' AND host != ''
			LIMIT ${EDGE_LINK_MAX_ROWS}
		) AS e INNER JOIN (
			SELECT ServiceName AS service, ${APP_HOST} AS host, count() AS spans FROM ${table}
			WHERE ${WINDOW} AND ServiceName != {service:String} AND ${SERVER} AND host != ''
			GROUP BY service, host ORDER BY spans DESC LIMIT ${EDGE_LINK_MAX_ROWS}
		) AS s ON e.host = s.host
		WHERE route != '' AND service != ''
		ORDER BY traces DESC, route, service LIMIT ${EDGE_LINK_MAX_ROWS}`,
		params: { start: Math.floor((end.getTime() - windowMs) / 1000), end: Math.ceil(end.getTime() / 1000), service: EDGE_SERVICE },
	};
}

/** Query rows as route → Edge app pairs; blanks left out. */
export function routeAppsOf(rows: Record<string, unknown>[]): { route: string; app: string }[] {
	return rows.map((r) => ({ route: str(r.route), app: str(r.app) })).filter((r) => r.route && r.app);
}

async function readLinkRows(databaseConfigId: string, built: (table: string) => Built, failure: string): Promise<Record<string, unknown>[]> {
	const { queryScopedTracesSql, traceReadScope } = await import("@/lib/platform/traces/clickhouse-read");
	const scope = await traceReadScope(databaseConfigId);
	const { sql, params } = built(scope.table);
	const { data, err } = await queryScopedTracesSql(sql, scope, databaseConfigId, { query_params: params, clickhouse_settings: { max_execution_time: 20 } });
	if (err) throw new Error(failure);
	return (Array.isArray(data) ? data : []) as Record<string, unknown>[];
}

/** The environment's Edge route → Edge app pairs from Edge's own events (bounded, cached). Throws when unreadable. */
export async function readEdgeRouteApps(databaseConfigId: string, now: Date): Promise<{ route: string; app: string }[]> {
	return cached(`${databaseConfigId}|app-aliases|route-apps`, EDGE_LINK_CACHE_MS, async () => routeAppsOf(await readLinkRows(databaseConfigId, (t) => edgeRouteAppsQuery(t, now), "Edge route apps could not be read.")));
}

/** The environment's Edge route → service links by shared host (bounded, cached). Throws when unreadable. */
export async function readEdgeHostLinks(databaseConfigId: string, now: Date): Promise<EdgeServiceLink[]> {
	return cached(`${databaseConfigId}|app-aliases|host-links`, EDGE_LINK_CACHE_MS, async () => linksOf(await readLinkRows(databaseConfigId, (t) => edgeHostLinksQuery(t, now), "Edge host links could not be read.")));
}

/** The environment's Edge route → service links (bounded, cached). Throws when the traces cannot be read. */
export async function readEdgeServiceLinks(databaseConfigId: string, now: Date): Promise<EdgeServiceLink[]> {
	return cached(`${databaseConfigId}|kcve|edge-links`, EDGE_LINK_CACHE_MS, async () => {
		const { queryScopedTracesSql, traceReadScope } = await import("@/lib/platform/traces/clickhouse-read");
		const scope = await traceReadScope(databaseConfigId);
		const { sql, params } = edgeServiceLinksQuery(scope.table, now);
		const { data, err } = await queryScopedTracesSql(sql, scope, databaseConfigId, { query_params: params, clickhouse_settings: { max_execution_time: 20 } });
		if (err) throw new Error("Edge route links could not be read.");
		return linksOf((Array.isArray(data) ? data : []) as Record<string, unknown>[]);
	});
}
