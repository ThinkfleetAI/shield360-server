import prisma from "@/lib/prisma";
import { intelligenceDataCollector } from "@/lib/platform/common";
import { cached } from "@/lib/platform/command-center/cache";
import { ch } from "@/lib/platform/collector/queries";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { ACTIVE_OUTCOMES } from "@/lib/platform/response-rules/shared";
import { maskTarget } from "@/lib/platform/response-rules/judge";
import { queryScopedTracesSql, traceReadScope } from "@/lib/platform/traces/clickhouse-read";
import { EDGE_SERVICE } from "@/lib/security/edge-traffic/shared";
import { storedAppRoutes } from "@/lib/security/rules/store";
import { EDGE_RULES_OF } from "@/lib/security/runtime-events/shared";
import {
	SINK_CLASSES,
	SLV_OTHER,
	SLV_ACTOR_WINDOW_MS,
	SLV_CACHE_MS,
	SLV_LIMITS,
	SLV_MAX_EXECUTION_TIME,
	SLV_STORY_WINDOW_MS,
	SLV_WINDOW_MS,
	routeAppsOf,
	sinkClassOf,
	ZERO_COUNTS,
	type ActiveBlock,
	type AgentAggRow,
	type EdgeAggRow,
	type LiveMapRaw,
	type RaspAggRow,
	type StoryBucket,
	type StoryFilter,
	type StreamRaw,
} from "@/lib/security/live/shared";
import type { DetailRaw } from "@/lib/security/live/detail";
import {
	REPLAY_CACHE_MS,
	REPLAY_DETAIL_MAX_MS,
	REPLAY_LIMITS,
	replayTierOf,
	type ReplayAgentRow,
	type ReplayEdgeRow,
	type ReplayEventRaw,
	type ReplayRaspRow,
	type ReplayRaw,
	type ReplayTrafficRow,
	type ReplayWindow,
} from "@/lib/security/live/replay";
import { siblingTableFor } from "@/lib/platform/telemetry/table-ref";
import { ROLLUP_HOURLY_TABLE } from "@/lib/platform/telemetry/trace-rollups/schema";
import { consoleLog } from "@/utils/log";

// SHIELD: live security views — every read behind the live connection map,
// the attack stream, a node's story and the actor investigation. The only
// file of the feature that reaches ClickHouse or the database.
//
// Read budget (prod ClickHouse has two threads, saturated by ingest):
//
//   map     two ClickHouse reads over the last 5 minutes and no more, each a
//           GROUP BY with a LIMIT: Edge request spans by client network,
//           country, kind, instance, app and route (bounded by Timestamp),
//           and RASP findings by app, route, attack and destination (bounded
//           by occurred_at). Plus indexed, bounded Postgres reads (gateway
//           calls grouped by agent, app and tool, blocks in force, contained
//           agents, what is installed, the rules engine's route -> app
//           record). Kept 8 s, served stale for 30 s more
//           while one refresh runs. When some Edge route has no known app,
//           at most two more, kept 5 minutes on their own: the newest 200
//           Edge traces of those routes (the small side), then the app's own
//           server spans in those traces (has({traces}), LIMIT 200), so the
//           app is named from its own spans (Edge passes its traceparent
//           upstream).
//   stream  the newest flagged Edge requests and RASP findings of the last 5
//           minutes (ORDER BY time DESC LIMIT 100 each), denied or waiting
//           gateway calls and response-rule records (Postgres). Kept 5 s.
//   story   one node over 15 minutes, per minute (GROUP BY minute LIMIT 60).
//           Kept 15 s per node.
//   detail  one node or link over 15 minutes (the side panel): one Edge
//           facet aggregate (LIMIT 8 BY facet, 200 rows), its newest 15 Edge
//           requests, its RASP findings (GROUP BY ... LIMIT 50), by its own
//           filter or by its newest requests' traces, and the app's server
//           spans in those same 15 traces (LIMIT 50). An Edge instance also
//           reads its sampled network-firewall flows (GROUP BY ... LIMIT 100)
//           and its sampled IDS and DNS records (GROUP BY ... LIMIT 100).
//           At most six reads. Kept 15 s per node.
//   actor   one client or agent over the last hour: its newest 200 Edge
//           requests, the RASP findings of those requests' traces (LIMIT
//           100), its response-rule records and its gateway calls. Kept 15 s.
//
// Every ClickHouse read runs with max_execution_time 10 and goes through
// dataCollector, so query_log names its caller. Every cache key names the
// environment; nothing in a request names one. What a viewer may see is
// applied after the cache (shared.ts). __tests__/lib/security/live/read-budget.test.ts
// holds every read here to its bound.

type Row = Record<string, unknown>;
type Built = { sql: string; params: Record<string, unknown> };

const CH_SETTINGS = { max_execution_time: SLV_MAX_EXECUTION_TIME };

export type LiveReader = {
	traces: (databaseConfigId: string, build: (table: string) => Built) => Promise<Row[]>;
	collector: (databaseConfigId: string, query: string, params?: Record<string, unknown>) => Promise<Row[]>;
};

export const defaultLiveReader: LiveReader = {
	traces: async (databaseConfigId, build) => {
		const scope = await traceReadScope(databaseConfigId);
		const { sql, params } = build(scope.table);
		const { data, err } = await queryScopedTracesSql(sql, scope, databaseConfigId, { query_params: params, clickhouse_settings: CH_SETTINGS });
		if (err) throw new Error("Edge requests could not be read.");
		return (Array.isArray(data) ? data : []) as Row[];
	},
	collector: async (databaseConfigId, query, params) => {
		if (!query.includes(tenantPredicate(databaseConfigId))) throw new Error("A collector query was about to run without its tenant filter.");
		const { data, err } = await intelligenceDataCollector({ query, ...(params ? { query_params: params } : {}), clickhouse_settings: CH_SETTINGS }, "query", databaseConfigId);
		if (err) throw new Error("Collector events could not be read.");
		return (Array.isArray(data) ? data : []) as Row[];
	},
};

const str = (v: unknown) => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));
const n = (v: unknown) => {
	const x = Number(v);
	return Number.isFinite(x) ? x : 0;
};

const attempt = async <T>(name: string, fn: () => Promise<T>): Promise<T | null> => {
	try {
		return await fn();
	} catch (err) {
		consoleLog(`Live security read failed (${name}): ${err instanceof Error ? err.name : "error"}`);
		return null;
	}
};

/** A ClickHouse time ("2026-11-19 12:00:00.000", UTC) as ISO 8601, or null. */
export function isoOf(value: unknown): string | null {
	const text = str(value);
	if (!text || text.startsWith("1970")) return null;
	const date = new Date(`${text.replace(" ", "T").replace(/(\.\d{3})\d*$/, "$1")}${/[zZ]|[+-]\d\d:?\d\d$/.test(text) ? "" : "Z"}`);
	return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

// ------------------------------------------------------------------ SQL (built without running, tested on their own)

const sa = (k: string) => `SpanAttributes['${k}']`;
const ra = (k: string) => `ResourceAttributes['${k}']`;
const INSTANCE = `if(${ra("service.instance.id")} != '', ${ra("service.instance.id")}, ${ra("host.name")})`;
const STATUS = `toUInt16OrZero(${sa("http.response.status_code")})`;
const ANSWERED = `${sa("shield360.edge.answered")} = 'true'`;
const FINDINGS = `arrayFilter(x -> x != '', arrayMap(a -> a['shield360.edge.rule'], Events.Attributes))`;
const WAF_HIT = `arrayExists(r -> startsWith(r, 'waf.') AND r != 'waf.failed', ${FINDINGS})`;
const TRAP_HIT = `arrayExists(r -> has({traps:Array(String)}, r), ${FINDINGS})`;
// SHIELD: request correlation — what Edge records of each request's size and user agent (cli/internal/edge/correlation.go).
const SIZE_ATTRS = { request: "http.request.body.size", response: "http.response.body.size" } as const;
const REQ_SIZE = `toUInt64OrZero(${sa(SIZE_ATTRS.request)})`;
const RESP_SIZE = `toUInt64OrZero(${sa(SIZE_ATTRS.response)})`;
const SPAN_WINDOW = "Timestamp >= toDateTime64({start:UInt64}, 9) AND Timestamp <= toDateTime64({end:UInt64}, 9)";
const EDGE_SPANS = `ServiceName = {service:String} AND SpanKind IN ('Server', 'SPAN_KIND_SERVER')`;
const APP_SPANS = `ServiceName != {service:String} AND SpanKind IN ('Server', 'SPAN_KIND_SERVER')`;

const spanWindow = (end: Date, windowMs: number) => ({ start: Math.floor((end.getTime() - windowMs) / 1000), end: Math.ceil(end.getTime() / 1000) });
// SHIELD: live map — the security baseline is a one-time look at how a process is set up when
// it starts (running as root, an unpinned config key...), not traffic: it never counts as an
// attack that got through. It stays on the app's runtime protection findings.
export const RASP_NOT_TRAFFIC = "attack != 'baseline'";
const raspWindow = (end: Date, windowMs: number) => `occurred_at >= ${ch(new Date(end.getTime() - windowMs))} AND occurred_at <= ${ch(end)} AND ${RASP_NOT_TRAFFIC}`;

/** Map: Edge requests of the last 5 minutes, by who, through which instance, to which app and route. */
export function edgeMapQuery(table: string, end: Date): Built {
	return {
		sql: `SELECT ${sa("shield360.edge.client.network")} AS network, ${sa("shield360.edge.geo.country")} AS country, ${sa("shield360.edge.client.kind")} AS kind,
			${INSTANCE} AS instance, ${sa("shield360.rasp.app")} AS app, ${sa("shield360.edge.route")} AS route,
			${sa("shield360.edge.bot.claim")} AS crawler, ${sa("shield360.edge.bot.result")} AS crawler_result,
			count() AS requests, countIf(${STATUS} >= 500) AS errors,
			countIf(${ANSWERED} AND notEmpty(${FINDINGS})) AS blocked,
			countIf(NOT (${ANSWERED}) AND ${WAF_HIT}) AS attacks,
			countIf(notEmpty(${FINDINGS})) AS flagged,
			countIf(${TRAP_HIT}) AS traps
			FROM ${table} WHERE ${SPAN_WINDOW} AND ${EDGE_SPANS}
			GROUP BY network, country, kind, instance, app, route, crawler, crawler_result ORDER BY requests DESC LIMIT ${SLV_LIMITS.edgeGroups}`,
		params: { ...spanWindow(end, SLV_WINDOW_MS), service: EDGE_SERVICE, traps: EDGE_RULES_OF.decoy },
	};
}

/** Map: RASP findings of the last 5 minutes, by app, route, attack and (for outbound and SSRF) destination. */
export function raspMapQuery(databaseConfigId: string, end: Date): string {
	return `SELECT app, route, attack, if(attack IN ('ssrf', 'outbound'), target, '') AS dest,
		sumIf(count, decision = 'blocked') AS blocked, sumIf(count, decision != 'blocked') AS monitored
		FROM ${COLLECTOR_TABLES.raspEvents} FINAL WHERE ${tenantPredicate(databaseConfigId)} AND ${raspWindow(end, SLV_WINDOW_MS)}
		GROUP BY app, route, attack, dest ORDER BY blocked + monitored DESC, app, route LIMIT ${SLV_LIMITS.raspGroups}`;
}

/** Stream: the newest flagged Edge requests of the last 5 minutes. */
export function edgeStreamQuery(table: string, end: Date): Built {
	return {
		sql: `SELECT toString(Timestamp) AS time, TraceId AS trace_id, ${sa("shield360.edge.client.network")} AS network, ${sa("shield360.edge.client.ip")} AS ip,
			${sa("shield360.edge.client.kind")} AS kind, ${sa("shield360.rasp.app")} AS app, ${sa("shield360.edge.route")} AS route,
			${sa("shield360.edge.answered")} AS answered, ${FINDINGS} AS findings
			FROM ${table} WHERE ${SPAN_WINDOW} AND ${EDGE_SPANS} AND has(Events.Name, 'shield360.edge.event')
			ORDER BY Timestamp DESC LIMIT ${SLV_LIMITS.streamEdge}`,
		params: { ...spanWindow(end, SLV_WINDOW_MS), service: EDGE_SERVICE },
	};
}

/** Stream: the newest RASP findings of the last 5 minutes. Labels only; never the snippet or input key. */
export function raspStreamQuery(databaseConfigId: string, end: Date): string {
	return `SELECT event_id, toString(occurred_at) AS occurred, app, route, attack, rule, decision, count, trace_id
		FROM ${COLLECTOR_TABLES.raspEvents} FINAL WHERE ${tenantPredicate(databaseConfigId)} AND ${raspWindow(end, SLV_WINDOW_MS)}
		ORDER BY occurred_at DESC, event_id LIMIT ${SLV_LIMITS.streamRasp}`;
}

const EDGE_FILTER_COLUMN = {
	network: sa("shield360.edge.client.network"),
	country: sa("shield360.edge.geo.country"),
	kind: sa("shield360.edge.client.kind"),
	instance: INSTANCE,
	app: sa("shield360.rasp.app"),
	route: sa("shield360.edge.route"),
} as const;

/**
 * One node's (or link's) Edge narrowing, over a window. An app also matches
 * the Edge routes the console knows it serves (`appRoutes`): Edge names a
 * route's app after the route when none was configured. Every value is bound.
 */
function edgeFilterWhere(end: Date, windowMs: number, filter: NonNullable<StoryFilter["edge"]>, appRoutes: string[] = []) {
	const params: Record<string, unknown> = { ...spanWindow(end, windowMs), service: EDGE_SERVICE };
	const where = [SPAN_WINDOW, EDGE_SPANS];
	for (const [key, column] of Object.entries(EDGE_FILTER_COLUMN)) {
		const value = filter[key as keyof typeof EDGE_FILTER_COLUMN];
		if (value === undefined) continue;
		params[`f_${key}`] = value;
		if (key === "app" && appRoutes.length) {
			params.f_app_routes = appRoutes;
			where.push(`(${column} = {f_app:String} OR has({f_app_routes:Array(String)}, ${EDGE_FILTER_COLUMN.route}))`);
		} else where.push(`${column} = {f_${key}:String}`);
	}
	return { where, params };
}

/** Story: one node's Edge requests over 15 minutes, per minute. Every value is a bound parameter. */
export function edgeStoryQuery(table: string, end: Date, filter: NonNullable<StoryFilter["edge"]>, appRoutes: string[] = []): Built {
	const { where, params } = edgeFilterWhere(end, SLV_STORY_WINDOW_MS, filter, appRoutes);
	return {
		sql: `SELECT toString(toStartOfMinute(Timestamp)) AS at, count() AS requests, countIf(${ANSWERED} AND notEmpty(${FINDINGS})) AS blocked, countIf(NOT (${ANSWERED}) AND ${WAF_HIT}) AS attacks
			FROM ${table} WHERE ${where.join(" AND ")} GROUP BY at ORDER BY at LIMIT ${SLV_LIMITS.storyBuckets}`,
		params,
	};
}

/** Story: one node's RASP findings over 15 minutes, per minute. */
export function raspStoryQuery(databaseConfigId: string, end: Date, filter: NonNullable<StoryFilter["rasp"]>, windowMs: number = SLV_STORY_WINDOW_MS): { sql: string; params: Record<string, unknown> } {
	const params: Record<string, unknown> = {};
	const where = [tenantPredicate(databaseConfigId), raspWindow(end, windowMs)];
	if (filter.app !== undefined) {
		params.f_app = filter.app;
		where.push("app = {f_app:String}");
	}
	if (filter.route !== undefined) {
		params.f_route = filter.route;
		where.push("route = {f_route:String}");
	}
	if (filter.attackClass !== undefined) {
		const cls = (SINK_CLASSES as readonly string[]).includes(filter.attackClass) ? filter.attackClass : "other";
		params.f_attacks = ATTACKS_BY_CLASS[cls as keyof typeof ATTACKS_BY_CLASS];
		where.push(cls === "other" ? "NOT has({f_attacks:Array(String)}, attack)" : "has({f_attacks:Array(String)}, attack)");
	}
	if (filter.dest !== undefined) {
		params.f_dest = filter.dest;
		where.push("target = {f_dest:String}");
	}
	return {
		sql: `SELECT toString(toStartOfMinute(occurred_at)) AS at, sumIf(count, decision = 'blocked') AS blocked, sumIf(count, decision != 'blocked') AS monitored
			FROM ${COLLECTOR_TABLES.raspEvents} FINAL WHERE ${where.join(" AND ")} GROUP BY at ORDER BY at LIMIT ${SLV_LIMITS.storyBuckets}`,
		params,
	};
}

const evList = (key: string) => `arrayFilter(x -> x != '', arrayMap(a -> a['${key}'], Events.Attributes))`;
const evSplit = (key: string) => `arrayDistinct(arrayFilter(x -> x != '', arrayFlatten(arrayMap(x -> splitByChar(',', x), ${evList(key)}))))`;
const ROUTE_APP = `concat(${sa("shield360.edge.route")}, char(1), ${sa("shield360.rasp.app")})`;

/**
 * Detail: what one node's (or link's) Edge traffic is, over 15 minutes, in
 * one aggregate: each request counted once under each facet (route, path's
 * first segment, method, status, network, country, network owner, client
 * type, claimed crawler, instance) and under each Edge rule, WAF attack type,
 * WAF rule id and WAF mode it carried. The top 8 values per facet, 200 rows
 * at most. Paths are the first segment only (Edge never records more).
 */
export function edgeDetailQuery(table: string, end: Date, filter: NonNullable<StoryFilter["edge"]>, appRoutes: string[] = [], windowMs: number = SLV_STORY_WINDOW_MS): Built {
	const { where, params } = edgeFilterWhere(end, windowMs, filter, appRoutes);
	const facets = `arrayConcat([('all', ''), ('route', ${ROUTE_APP}), ('path', ${sa("shield360.edge.path")}), ('method', ${sa("http.request.method")}), ('status', toString(${STATUS})),
			('network', ${sa("shield360.edge.client.network")}), ('country', ${sa("shield360.edge.geo.country")}), ('asorg', ${sa("shield360.edge.as.org")}), ('kind', ${sa("shield360.edge.client.kind")}),
			('bot', ${sa("shield360.edge.bot.claim")}), ('instance', ${INSTANCE}), ('ua', ${sa("user_agent.original")})],
			arrayMap(r -> ('rule', r), arrayDistinct(${FINDINGS})), arrayMap(a -> ('attack', a), ${evSplit("shield360.edge.waf.attacks")}),
			arrayMap(a -> ('wafrule', a), ${evSplit("shield360.edge.waf.rules")}), arrayMap(a -> ('mode', concat(${sa("shield360.edge.route")}, char(1), a)), arrayDistinct(${evList("shield360.edge.waf.mode")})))`;
	return {
		sql: `SELECT f.1 AS facet, f.2 AS value, count() AS requests, countIf(${ANSWERED} AND notEmpty(${FINDINGS})) AS blocked, countIf(NOT (${ANSWERED}) AND ${WAF_HIT}) AS attacks,
			countIf(${STATUS} >= 500) AS errors, countIf(notEmpty(${FINDINGS})) AS flagged, round(quantile(0.95)(toFloat64OrZero(${sa("shield360.edge.upstream_ms")})), 1) AS p95_ms,
			countIf(${sa(SIZE_ATTRS.request)} != '') AS sized, sum(${REQ_SIZE}) AS req_bytes, sum(${RESP_SIZE}) AS resp_bytes,
			round(quantile(0.95)(${REQ_SIZE})) AS req_p95, round(quantile(0.95)(${RESP_SIZE})) AS resp_p95
			FROM ${table} ARRAY JOIN ${facets} AS f WHERE ${where.join(" AND ")} AND (f.2 != '' OR f.1 = 'all')
			GROUP BY facet, value ORDER BY requests DESC, value LIMIT ${SLV_LIMITS.detailPerFacet} BY facet LIMIT ${SLV_LIMITS.detailRows}`,
		params,
	};
}

/** Detail: one node's newest Edge requests over 15 minutes, with what Edge found on each. */
export function edgeRecentQuery(table: string, end: Date, filter: NonNullable<StoryFilter["edge"]>, appRoutes: string[] = [], windowMs: number = SLV_STORY_WINDOW_MS): Built {
	const { where, params } = edgeFilterWhere(end, windowMs, filter, appRoutes);
	return {
		sql: `SELECT toString(Timestamp) AS time, TraceId AS trace_id, SpanId AS span_id, ${sa("http.request.method")} AS method, ${sa("shield360.edge.path")} AS path, ${STATUS} AS status,
			${sa("shield360.edge.answered")} AS answered, ${FINDINGS} AS findings, ${evSplit("shield360.edge.waf.attacks")} AS attacks, ${evSplit("shield360.edge.waf.rules")} AS waf_rules,
			${sa("shield360.edge.route")} AS route, ${sa("shield360.rasp.app")} AS app, ${sa("shield360.edge.client.network")} AS network, ${sa("shield360.edge.client.ip")} AS ip,
			${sa("shield360.edge.client.kind")} AS kind, ${sa("shield360.edge.geo.country")} AS country,
			${sa("shield360.edge.request_id")} AS request_id, ${sa("user_agent.original")} AS user_agent, ${REQ_SIZE} AS req_bytes, ${RESP_SIZE} AS resp_bytes
			FROM ${table} WHERE ${where.join(" AND ")} ORDER BY Timestamp DESC LIMIT ${SLV_LIMITS.detailRecent}`,
		params,
	};
}

/**
 * Detail: one node's RASP findings over 15 minutes, by attack, route,
 * decision and (outbound and SSRF only) destination. Narrowed by the node's
 * filter, or, for a client, to the traces of its newest requests.
 */
export function raspDetailQuery(
	databaseConfigId: string,
	end: Date,
	filter: NonNullable<StoryFilter["rasp"]> | null,
	traces?: string[],
	windowMs: number = SLV_STORY_WINDOW_MS
): { sql: string; params: Record<string, unknown> } {
	const base = filter ? raspStoryQuery(databaseConfigId, end, filter, windowMs) : null;
	const params: Record<string, unknown> = { ...(base?.params ?? {}) };
	const where = base ? base.sql.slice(base.sql.indexOf(" WHERE ") + 7, base.sql.indexOf(" GROUP BY ")) : `${tenantPredicate(databaseConfigId)} AND ${raspWindow(end, windowMs)}`;
	let clause = where;
	if (traces) {
		params.traces = traces;
		clause += " AND has({traces:Array(String)}, trace_id)";
	}
	return {
		sql: `SELECT attack, route, app, decision, if(attack IN ('ssrf', 'outbound'), target, '') AS dest, sum(count) AS count
			FROM ${COLLECTOR_TABLES.raspEvents} FINAL WHERE ${clause} GROUP BY attack, route, app, decision, dest ORDER BY count DESC LIMIT ${SLV_LIMITS.detailRasp}`,
		params,
	};
}

/**
 * Detail: the app's own server spans in the traces of a node's newest Edge
 * requests (Edge passes its traceparent upstream, so the app's request span
 * shares Edge's trace). The trace ids are the small side, read first; every
 * one is bound.
 */
export function appSpansQuery(table: string, end: Date, traces: string[], windowMs: number = SLV_STORY_WINDOW_MS, limit: number = SLV_LIMITS.detailAppSpans): Built {
	return {
		sql: `SELECT TraceId AS trace_id, ServiceName AS service, ${sa("http.route")} AS route, toUInt16OrZero(${sa("http.response.status_code")}) AS status,
			round(Duration / 1e6, 1) AS ms, ${sa("shield360.edge.request_id")} AS request_id
			FROM ${table} WHERE ${SPAN_WINDOW} AND ${APP_SPANS} AND has({traces:Array(String)}, TraceId)
			ORDER BY Timestamp DESC LIMIT ${limit}`,
		params: { ...spanWindow(end, windowMs), service: EDGE_SERVICE, traces },
	};
}

/** Map: the newest Edge traces of routes with no known app (the small side of the same-trace read). */
export function routeTracesQuery(table: string, end: Date, routes: string[]): Built {
	return {
		sql: `SELECT TraceId AS trace_id, ${sa("shield360.edge.route")} AS route FROM ${table}
			WHERE ${SPAN_WINDOW} AND ${EDGE_SPANS} AND has({routes:Array(String)}, ${sa("shield360.edge.route")})
			ORDER BY Timestamp DESC LIMIT ${SLV_LIMITS.traceAppsTraces}`,
		params: { ...spanWindow(end, SLV_WINDOW_MS), service: EDGE_SERVICE, routes },
	};
}

/**
 * Detail: an Edge instance's sampled network-firewall flows (#1008) over 15
 * minutes, by client network, direction, protocol, port and decision. Edge
 * sends each sampled flow as a span of its own carrying one
 * shield360.edge.event with rule netfw.flow.
 */
export function netfwDetailQuery(table: string, end: Date, instance: string, network?: string, windowMs: number = SLV_STORY_WINDOW_MS): Built {
	const params: Record<string, unknown> = { ...spanWindow(end, windowMs), service: EDGE_SERVICE, f_instance: instance };
	let narrow = "";
	if (network !== undefined) {
		params.f_network = network;
		narrow = " AND a['shield360.edge.client.network'] = {f_network:String}";
	}
	return {
		sql: `SELECT a['shield360.edge.client.network'] AS network, a['shield360.edge.client.ip'] AS ip, a['shield360.edge.netfw.direction'] AS direction,
			a['shield360.edge.netfw.protocol'] AS protocol, a['shield360.edge.netfw.port'] AS port, a['shield360.edge.decision'] AS decision, count() AS flows
			FROM ${table} ARRAY JOIN Events.Attributes AS a
			WHERE ${SPAN_WINDOW} AND ServiceName = {service:String} AND SpanName = 'shield360.edge.event' AND ${INSTANCE} = {f_instance:String}
			AND a['shield360.edge.rule'] = 'netfw.flow'${narrow}
			GROUP BY network, ip, direction, protocol, port, decision ORDER BY flows DESC LIMIT ${SLV_LIMITS.detailNetfw}`,
		params,
	};
}

/**
 * SHIELD: network flows — detail: an Edge instance's sampled intrusion
 * detection records (ids.flow) and DNS lookups (dns.query) over the window:
 * which inside address talked to which outside name or address, by
 * protocol, with counts. Each is a span of its own carrying one
 * shield360.edge.event. The outside address is as the instance reports a
 * client (network, full address only when it is set to); detail.ts masks.
 */
export function edgeFlowsDetailQuery(table: string, end: Date, instance: string, network?: string, windowMs: number = SLV_STORY_WINDOW_MS): Built {
	const params: Record<string, unknown> = { ...spanWindow(end, windowMs), service: EDGE_SERVICE, f_instance: instance };
	let narrow = "";
	if (network !== undefined) {
		params.f_network = network;
		narrow = " AND a['shield360.edge.client.network'] = {f_network:String}";
	}
	const dns = "a['shield360.edge.rule'] = 'dns.query'";
	return {
		sql: `SELECT a['shield360.edge.rule'] AS rule,
			if(${dns}, a['shield360.edge.dns.client.address'], a['shield360.edge.ids.inside.address']) AS inside,
			lower(if(${dns}, a['shield360.edge.dns.name'], multiIf(a['shield360.edge.ids.tls.sni'] != '', a['shield360.edge.ids.tls.sni'], a['shield360.edge.ids.http.host'] != '', a['shield360.edge.ids.http.host'], a['shield360.edge.ids.dns.query']))) AS name,
			a['shield360.edge.client.network'] AS network, a['shield360.edge.client.ip'] AS ip,
			if(${dns}, 'dns', if(a['shield360.edge.ids.app_proto'] != '', a['shield360.edge.ids.app_proto'], a['shield360.edge.ids.proto'])) AS protocol, count() AS flows
			FROM ${table} ARRAY JOIN Events.Attributes AS a
			WHERE ${SPAN_WINDOW} AND ServiceName = {service:String} AND SpanName = 'shield360.edge.event' AND ${INSTANCE} = {f_instance:String}
			AND a['shield360.edge.rule'] IN ('ids.flow', 'dns.query')${narrow}
			GROUP BY rule, inside, name, network, ip, protocol ORDER BY flows DESC LIMIT ${SLV_LIMITS.detailFlows}`,
		params,
	};
}

const KNOWN_ATTACKS = ["sql_injection", "nosql_injection", "command_injection", "shell_spawn", "path_traversal", "file_write", "ssrf", "outbound", "deserialization", "code_injection", "xxe", "xss"];
/** Attack types by what they reach; "other" is every attack type not listed. */
const ATTACKS_BY_CLASS = {
	database: KNOWN_ATTACKS.filter((a) => sinkClassOf(a) === "database"),
	shell: KNOWN_ATTACKS.filter((a) => sinkClassOf(a) === "shell"),
	file: KNOWN_ATTACKS.filter((a) => sinkClassOf(a) === "file"),
	network: KNOWN_ATTACKS.filter((a) => sinkClassOf(a) === "network"),
	code: KNOWN_ATTACKS.filter((a) => sinkClassOf(a) === "code"),
	other: KNOWN_ATTACKS,
} as const;

export type ActorKind = "network" | "ip" | "agent";

/** Actor: one client's newest Edge requests over the last hour. */
export function edgeActorQuery(table: string, end: Date, kind: "network" | "ip", value: string): Built {
	const column = kind === "ip" ? sa("shield360.edge.client.ip") : sa("shield360.edge.client.network");
	return {
		sql: `SELECT toString(Timestamp) AS time, TraceId AS trace_id, ${INSTANCE} AS instance, ${sa("shield360.rasp.app")} AS app, ${sa("shield360.edge.route")} AS route,
			${sa("http.request.method")} AS method, ${STATUS} AS status, ${sa("shield360.edge.answered")} AS answered, ${FINDINGS} AS findings,
			arrayFilter(x -> x != '', arrayMap(a -> a['shield360.edge.waf.attacks'], Events.Attributes)) AS attacks,
			${sa("shield360.edge.client.kind")} AS kind, ${sa("shield360.edge.geo.country")} AS country, ${sa("shield360.edge.client.network")} AS network
			FROM ${table} WHERE ${SPAN_WINDOW} AND ${EDGE_SPANS} AND ${column} = {actor:String}
			ORDER BY Timestamp DESC LIMIT ${SLV_LIMITS.actorEdge}`,
		params: { ...spanWindow(end, SLV_ACTOR_WINDOW_MS), service: EDGE_SERVICE, actor: value },
	};
}

/** Actor: the RASP findings in those requests' traces, over the same hour. */
export function raspActorQuery(databaseConfigId: string, end: Date): string {
	return `SELECT event_id, toString(occurred_at) AS occurred, app, route, attack, rule, decision, count, trace_id
		FROM ${COLLECTOR_TABLES.raspEvents} FINAL WHERE ${tenantPredicate(databaseConfigId)} AND ${raspWindow(end, SLV_ACTOR_WINDOW_MS)} AND has({traces:Array(String)}, trace_id)
		ORDER BY occurred_at DESC, event_id LIMIT ${SLV_LIMITS.actorRasp}`;
}

// ------------------------------------------------------------------ map

function toEdgeAgg(r: Row): EdgeAggRow {
	return {
		network: str(r.network),
		country: str(r.country),
		kind: str(r.kind) || "unknown",
		// SHIELD: crawler handling — the claimed crawler and its verification, for the badge and the coloring.
		...(str(r.crawler) && /^(signed:)?[a-z0-9.-]{1,80}$/.test(str(r.crawler)) ? { crawler: str(r.crawler), crawlerResult: str(r.crawler_result) } : {}),
		instance: str(r.instance),
		app: str(r.app),
		route: str(r.route),
		counts: { ...ZERO_COUNTS, requests: n(r.requests), errors: n(r.errors), blocked: n(r.blocked), attacks: n(r.attacks), flagged: n(r.flagged), traps: n(r.traps) },
	};
}
const toRaspAgg = (r: Row): RaspAggRow => ({ app: str(r.app), route: str(r.route), attack: str(r.attack), dest: str(r.dest), blocked: n(r.blocked), monitored: n(r.monitored) });

type GatewayGroup = { agentId: string; agentName: string; appName?: string; tool: string; status: string; _count: { _all: number } };

export async function readLiveMap(databaseConfigId: string, end: Date, reader: LiveReader = defaultLiveReader): Promise<LiveMapRaw> {
	const since = new Date(end.getTime() - SLV_WINDOW_MS);
	const [edge, rasp, agents, active, killed, setup, appRoutes] = await Promise.all([
		attempt("map_edge", async () => (await reader.traces(databaseConfigId, (t) => edgeMapQuery(t, end))).map(toEdgeAgg)),
		attempt("map_rasp", async () => (await reader.collector(databaseConfigId, raspMapQuery(databaseConfigId, end))).map(toRaspAgg)),
		attempt("map_agents", async () => {
			const groups = (await prisma.gatewayAction.groupBy({
				by: ["agentId", "agentName", "appName", "tool", "status"],
				where: { databaseConfigId, createdAt: { gte: since } },
				_count: { _all: true },
				orderBy: { agentId: "asc" },
				take: SLV_LIMITS.agentGroups,
			})) as unknown as GatewayGroup[];
			const rows = new Map<string, AgentAggRow>();
			for (const g of groups) {
				const app = g.appName ?? "";
				const key = `${g.agentId}\u0001${g.tool}\u0001${app}`;
				const row = rows.get(key) ?? { agentId: g.agentId, agentName: g.agentName, tool: g.tool, calls: 0, denied: 0, failed: 0, waiting: 0, ...(app ? { app } : {}) };
				const count = g._count?._all ?? 0;
				row.calls += count;
				if (g.status === "denied") row.denied += count;
				else if (g.status === "failed") row.failed += count;
				else if (g.status === "awaiting_approval") row.waiting += count;
				if (!row.agentName && g.agentName) row.agentName = g.agentName;
				rows.set(key, row);
			}
			return Array.from(rows.values());
		}),
		attempt("map_active", async () =>
			(
				await prisma.responseAction.findMany({
					where: { databaseConfigId, targetKind: "client_ip", outcome: { in: [...ACTIVE_OUTCOMES] }, expiresAt: { gt: end } },
					orderBy: { createdAt: "desc" },
					take: 200,
					select: { id: true, target: true, outcome: true, expiresAt: true },
				})
			).map((a): ActiveBlock => ({ id: a.id, target: a.target, outcome: a.outcome, expiresAt: a.expiresAt ? a.expiresAt.toISOString() : null }))
		),
		attempt("map_killed", async () =>
			(await prisma.agentAuthorizationProfile.findMany({ where: { databaseConfigId, killedAt: { not: null } }, select: { agentId: true }, take: 200 })).map((p) => p.agentId)
		),
		attempt("map_setup", async () => {
			const [edgeInstances, raspApps, agentsKnown] = await Promise.all([
				prisma.edgeInstance.count({ where: { databaseConfigId } }),
				prisma.raspSetting.count({ where: { databaseConfigId } }),
				prisma.agentIdentity.count({ where: { databaseConfigId } }),
			]);
			return { edge: edgeInstances > 0, rasp: raspApps > 0, gateway: agentsKnown > 0 };
		}),
		// Which app each Edge route serves, as the rules engine last saved it (one indexed row).
		attempt("map_routes", async () => {
			const row = await prisma.securityRuleSetVersion.findFirst({ where: { databaseConfigId }, orderBy: { version: "desc" }, select: { appRoutes: true } });
			return storedAppRoutes(row?.appRoutes ?? {});
		}),
	]);
	// The app of a route Edge names after itself and the rules engine does not know: from the app's own spans.
	const known = routeAppsOf(appRoutes);
	const unresolved = Array.from(new Set((edge ?? []).filter((r) => r.route && (!r.app || r.app === r.route) && !known.has(r.route)).map((r) => r.route)))
		.sort()
		.slice(0, 64);
	const traceApps = unresolved.length ? await attempt("map_trace_apps", () => cachedTraceApps(databaseConfigId, unresolved, end, reader)) : undefined;
	return { at: end.toISOString(), windowMs: SLV_WINDOW_MS, edge, rasp, agents, active, killed, setup, appRoutes, ...(traceApps !== undefined ? { traceApps } : {}) };
}

/**
 * Each route's app as the app's own server spans name it, from the newest
 * Edge traces of those routes: two bounded reads, the small side first. The
 * service seen most often wins. Kept 5 minutes per environment and route set.
 */
export async function readTraceApps(databaseConfigId: string, routes: string[], end: Date, reader: LiveReader = defaultLiveReader): Promise<Record<string, string>> {
	const edge = await reader.traces(databaseConfigId, (t) => routeTracesQuery(t, end, routes));
	const routeOf = new Map<string, string>();
	for (const r of edge) if (str(r.trace_id) && str(r.route)) routeOf.set(str(r.trace_id), str(r.route));
	if (!routeOf.size) return {};
	const spans = await reader.traces(databaseConfigId, (t) => appSpansQuery(t, end, Array.from(routeOf.keys()), SLV_WINDOW_MS, SLV_LIMITS.traceAppsSpans));
	const counts = new Map<string, Map<string, number>>();
	for (const s of spans) {
		const route = routeOf.get(str(s.trace_id));
		const service = str(s.service);
		if (!route || !service) continue;
		const m = counts.get(route) ?? new Map<string, number>();
		m.set(service, (m.get(service) ?? 0) + 1);
		counts.set(route, m);
	}
	const out: Record<string, string> = {};
	for (const [route, m] of Array.from(counts.entries())) out[route] = Array.from(m.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0];
	return out;
}

function cachedTraceApps(databaseConfigId: string, routes: string[], end: Date, reader?: LiveReader): Promise<Record<string, string>> {
	return cached(`${databaseConfigId}|seclive|traceapps|${routes.join("\u0001")}`, SLV_CACHE_MS.traceApps, () => readTraceApps(databaseConfigId, routes, end, reader), end.getTime(), SLV_CACHE_MS.stale);
}

/** The map's raw aggregate for one environment, shared by every viewer of it. */
export function cachedLiveMap(databaseConfigId: string, now: () => Date = () => new Date(), reader?: LiveReader): Promise<LiveMapRaw> {
	return cached(`${databaseConfigId}|seclive|map`, SLV_CACHE_MS.map, () => readLiveMap(databaseConfigId, now(), reader), now().getTime(), SLV_CACHE_MS.stale);
}

// ------------------------------------------------------------------ stream

export async function readStream(databaseConfigId: string, end: Date, reader: LiveReader = defaultLiveReader): Promise<StreamRaw> {
	const since = new Date(end.getTime() - SLV_WINDOW_MS);
	const [edge, rasp, agents, rules] = await Promise.all([
		attempt("stream_edge", () => reader.traces(databaseConfigId, (t) => edgeStreamQuery(t, end))),
		attempt("stream_rasp", () => reader.collector(databaseConfigId, raspStreamQuery(databaseConfigId, end))),
		attempt("stream_agents", async () =>
			(
				await prisma.gatewayAction.findMany({
					where: { databaseConfigId, createdAt: { gte: since }, status: { in: ["denied", "awaiting_approval", "failed"] } },
					orderBy: { createdAt: "desc" },
					take: SLV_LIMITS.streamAgents,
					select: { id: true, createdAt: true, agentId: true, agentName: true, tool: true, status: true, reasonCodes: true },
				})
			).map((r) => ({ ...r, createdAt: r.createdAt.toISOString() }) as Row)
		),
		attempt("stream_rules", async () =>
			(
				await prisma.responseAction.findMany({
					where: { databaseConfigId, createdAt: { gte: since } },
					orderBy: { createdAt: "desc" },
					take: SLV_LIMITS.streamRules,
					select: { id: true, createdAt: true, targetKind: true, target: true, outcome: true, ruleName: true },
				})
			).map((r) => ({ ...r, createdAt: r.createdAt.toISOString() }) as Row)
		),
	]);
	return { at: end.toISOString(), edge, rasp, agents, rules };
}

export function cachedStream(databaseConfigId: string, now: () => Date = () => new Date(), reader?: LiveReader): Promise<StreamRaw> {
	return cached(`${databaseConfigId}|seclive|stream`, SLV_CACHE_MS.stream, () => readStream(databaseConfigId, now(), reader), now().getTime(), SLV_CACHE_MS.stale);
}

// ------------------------------------------------------------------ story

export type StoryRaw = { at: string; rows: { at: string | null; key: keyof Omit<StoryBucket, "at">; value: number }[]; parts: { edge: boolean | null; rasp: boolean | null; agents: boolean | null } };

export async function readStory(databaseConfigId: string, filter: StoryFilter, end: Date, withAgents: boolean, reader: LiveReader = defaultLiveReader): Promise<StoryRaw> {
	const rows: StoryRaw["rows"] = [];
	const appRoutes = filter.edge?.app ? await routesOfApp(databaseConfigId, filter.edge.app) : [];
	const [edge, rasp, agents] = await Promise.all([
		filter.edge
			? attempt("story_edge", async () => {
					for (const r of await reader.traces(databaseConfigId, (t) => edgeStoryQuery(t, end, filter.edge!, appRoutes))) {
						const at = isoOf(r.at);
						rows.push({ at, key: "requests", value: n(r.requests) }, { at, key: "blocked", value: n(r.blocked) }, { at, key: "attacks", value: n(r.attacks) });
					}
					return true;
				})
			: Promise.resolve(undefined),
		filter.rasp
			? attempt("story_rasp", async () => {
					const q = raspStoryQuery(databaseConfigId, end, filter.rasp!);
					for (const r of await reader.collector(databaseConfigId, q.sql, q.params)) {
						const at = isoOf(r.at);
						rows.push({ at, key: "findings", value: n(r.blocked) + n(r.monitored) }, { at, key: "blocked", value: n(r.blocked) }, { at, key: "attacks", value: n(r.monitored) });
					}
					return true;
				})
			: Promise.resolve(undefined),
		filter.agents && withAgents
			? attempt("story_agents", async () => {
					const where: Record<string, unknown> = { databaseConfigId, createdAt: { gte: new Date(end.getTime() - SLV_STORY_WINDOW_MS) } };
					if (filter.agents!.agentId !== undefined) where.agentId = filter.agents!.agentId;
					if (filter.agents!.tool !== undefined) where.tool = filter.agents!.tool;
					const calls = await prisma.gatewayAction.findMany({ where, orderBy: { createdAt: "desc" }, take: 500, select: { createdAt: true, status: true } });
					for (const c of calls) {
						const at = c.createdAt.toISOString();
						rows.push({ at, key: "calls", value: 1 });
						if (c.status === "denied") rows.push({ at, key: "denied", value: 1 });
					}
					return true;
				})
			: Promise.resolve(undefined),
	]);
	const state = (v: boolean | null | undefined) => (v === undefined ? null : v === null ? false : true);
	return { at: end.toISOString(), rows, parts: { edge: state(edge), rasp: state(rasp), agents: filter.agents ? (withAgents ? state(agents) : null) : null } };
}

export function cachedStory(databaseConfigId: string, key: string, filter: StoryFilter, withAgents: boolean, now: () => Date = () => new Date(), reader?: LiveReader): Promise<StoryRaw> {
	return cached(`${databaseConfigId}|seclive|story|${withAgents ? "a" : "-"}|${key}`, SLV_CACHE_MS.story, () => readStory(databaseConfigId, filter, now(), withAgents, reader), now().getTime(), SLV_CACHE_MS.stale);
}

// ------------------------------------------------------------------ detail

/** The Edge routes the rules engine last saw serving one app (one indexed row); [] when unknown or unreadable. */
async function routesOfApp(databaseConfigId: string, app: string): Promise<string[]> {
	const record = await attempt("app_routes", async () => {
		const row = await prisma.securityRuleSetVersion.findFirst({ where: { databaseConfigId }, orderBy: { version: "desc" }, select: { appRoutes: true } });
		return storedAppRoutes(row?.appRoutes ?? {});
	});
	return (record?.[app] ?? []).slice(0, 64);
}

/**
 * A node's (or link's) detail over 15 minutes: at most six ClickHouse
 * reads, each bounded by time and LIMITed: the Edge facet aggregate, the
 * newest Edge requests and, for an Edge instance, its sampled firewall flows
 * and its sampled IDS and DNS records (in parallel); then the RASP findings, narrowed by the node's own filter or,
 * for a client, to its newest requests' traces, and the app's server spans in
 * those traces (in parallel). Plus
 * bounded Postgres reads: the app's protection settings and the agents' calls.
 */
export async function readDetail(
	databaseConfigId: string,
	filter: StoryFilter,
	end: Date,
	withAgents: boolean,
	reader: LiveReader = defaultLiveReader,
	// SHIELD: live map replay — a paused frame's exact range (at most an hour) instead of the last 15 minutes.
	windowMs: number = SLV_STORY_WINDOW_MS
): Promise<DetailRaw> {
	const raw: DetailRaw = { at: end.toISOString() };
	const exact = windowMs !== SLV_STORY_WINDOW_MS;
	const app = filter.rasp?.app ?? filter.edge?.app;
	const appRoutes = filter.edge?.app ? await routesOfApp(databaseConfigId, filter.edge.app) : [];
	const instance = filter.edge?.instance;
	const [facets, recent, protection, agents, netfw, flows] = await Promise.all([
		filter.edge ? attempt("detail_edge", () => reader.traces(databaseConfigId, (t) => edgeDetailQuery(t, end, filter.edge!, appRoutes, windowMs))) : Promise.resolve(undefined),
		filter.edge ? attempt("detail_recent", () => reader.traces(databaseConfigId, (t) => edgeRecentQuery(t, end, filter.edge!, appRoutes, windowMs))) : Promise.resolve(undefined),
		app !== undefined && app !== ""
			? attempt("detail_protection", () => prisma.raspSetting.findFirst({ where: { databaseConfigId, app }, select: { enabled: true, mode: true, killSwitch: true } }))
			: Promise.resolve(undefined),
		filter.agents
			? withAgents
				? attempt("detail_agents", async () => {
						const where: Record<string, unknown> = { databaseConfigId, createdAt: { gte: new Date(end.getTime() - windowMs), ...(exact ? { lte: end } : {}) } };
						if (filter.agents!.agentId !== undefined) where.agentId = filter.agents!.agentId;
						if (filter.agents!.tool !== undefined) where.tool = filter.agents!.tool;
						return (await prisma.gatewayAction.findMany({
							where,
							orderBy: { createdAt: "desc" },
							take: SLV_LIMITS.detailAgents,
							select: { id: true, createdAt: true, agentId: true, agentName: true, tool: true, status: true, reasonCodes: true },
						})) as unknown as Row[];
					})
				: Promise.resolve([] as Row[])
			: Promise.resolve(undefined),
		// SHIELD: an Edge instance's sampled network-firewall flows (#1008).
		instance ? attempt("detail_netfw", () => reader.traces(databaseConfigId, (t) => netfwDetailQuery(t, end, instance, filter.edge?.network, windowMs))) : Promise.resolve(undefined),
		// SHIELD: network flows — its sampled IDS and DNS records.
		instance ? attempt("detail_flows", () => reader.traces(databaseConfigId, (t) => edgeFlowsDetailQuery(t, end, instance, filter.edge?.network, windowMs))) : Promise.resolve(undefined),
	]);
	if (facets !== undefined) raw.edgeFacets = facets;
	if (recent !== undefined) raw.edgeRecent = recent;
	if (protection !== undefined) raw.protection = protection;
	if (agents !== undefined) raw.agents = agents;
	if (netfw !== undefined) raw.netfw = netfw;
	if (flows !== undefined) raw.flows = flows;
	// The node's newest requests' traces: what they did in the app (RASP), and the app's own server span for each.
	const traces = Array.from(new Set((recent ?? []).map((r) => str(r.trace_id)).filter(Boolean))).slice(0, SLV_LIMITS.detailRecent);
	const raspRead = (q: { sql: string; params: Record<string, unknown> }) => attempt("detail_rasp", () => reader.collector(databaseConfigId, q.sql, q.params));
	const [rasp, appSpans] = await Promise.all([
		filter.rasp
			? raspRead(raspDetailQuery(databaseConfigId, end, filter.rasp, undefined, windowMs))
			: filter.edge
				? traces.length
					? raspRead(raspDetailQuery(databaseConfigId, end, null, traces, windowMs))
					: Promise.resolve([] as Row[])
				: Promise.resolve(undefined),
		filter.edge
			? traces.length
				? attempt("detail_app_spans", () => reader.traces(databaseConfigId, (t) => appSpansQuery(t, end, traces, windowMs)))
				: Promise.resolve([] as Row[])
			: Promise.resolve(undefined),
	]);
	if (!filter.rasp && filter.edge) raw.raspByTrace = true;
	if (rasp !== undefined) raw.rasp = rasp;
	if (appSpans !== undefined) raw.appSpans = appSpans;
	return raw;
}

export function cachedDetail(databaseConfigId: string, key: string, filter: StoryFilter, withAgents: boolean, now: () => Date = () => new Date(), reader?: LiveReader): Promise<DetailRaw> {
	return cached(`${databaseConfigId}|seclive|detail|${withAgents ? "a" : "-"}|${key}`, SLV_CACHE_MS.story, () => readDetail(databaseConfigId, filter, now(), withAgents, reader), now().getTime(), SLV_CACHE_MS.stale);
}

/** SHIELD: live map replay — a node's detail over one paused frame's exact range (at most an hour). Kept a minute per node and range. */
export function cachedDetailRange(databaseConfigId: string, key: string, filter: StoryFilter, withAgents: boolean, range: ReplayWindow, reader?: LiveReader, now: number = Date.now()): Promise<DetailRaw> {
	const windowMs = Math.min(REPLAY_DETAIL_MAX_MS, Math.max(1_000, range.to - range.from));
	return cached(
		`${databaseConfigId}|seclive|detail|${withAgents ? "a" : "-"}|${range.from}-${range.to}|${key}`,
		REPLAY_CACHE_MS.detail,
		() => readDetail(databaseConfigId, filter, new Date(range.to), withAgents, reader, windowMs),
		now,
		REPLAY_CACHE_MS.stale
	);
}

// ------------------------------------------------------------------ actor

export type ActorRaw = {
	at: string;
	kind: ActorKind;
	value: string;
	edge: Row[] | null;
	rasp: Row[] | null;
	rules: Row[] | null;
	agent: { name: string; killed: boolean; calls: Row[] } | null | undefined;
};

/** The masked form of a client address in a response-rule record, for viewers who may not see addresses. */
export const maskedRuleTarget = (kind: string, target: string) => maskTarget(kind as Parameters<typeof maskTarget>[0], target);

export async function readActor(databaseConfigId: string, kind: ActorKind, value: string, end: Date, reader: LiveReader = defaultLiveReader): Promise<ActorRaw> {
	if (kind === "agent") {
		const agent = await attempt("actor_agent", async () => {
			const identity = await prisma.agentIdentity.findFirst({ where: { id: value, databaseConfigId }, select: { id: true, name: true } });
			if (!identity) return null;
			const [profile, calls] = await Promise.all([
				prisma.agentAuthorizationProfile.findFirst({ where: { agentId: value, databaseConfigId }, select: { killedAt: true } }),
				prisma.gatewayAction.findMany({
					where: { databaseConfigId, agentId: value, createdAt: { gte: new Date(end.getTime() - SLV_ACTOR_WINDOW_MS) } },
					orderBy: { createdAt: "desc" },
					take: SLV_LIMITS.actorAgent,
					select: { id: true, createdAt: true, tool: true, action: true, status: true, reasonCodes: true, resourceKind: true },
				}),
			]);
			return { name: identity.name ?? value, killed: !!profile?.killedAt, calls: calls.map((c) => ({ ...c, createdAt: c.createdAt.toISOString() }) as Row) };
		});
		return { at: end.toISOString(), kind, value, edge: [], rasp: [], rules: [], agent: agent === null ? null : agent };
	}
	const edge = await attempt("actor_edge", () => reader.traces(databaseConfigId, (t) => edgeActorQuery(t, end, kind, value)));
	const traces = Array.from(new Set((edge ?? []).map((r) => str(r.trace_id)).filter(Boolean))).slice(0, SLV_LIMITS.actorEdge);
	const network = kind === "network" ? value : str(edge?.[0]?.network);
	const [rasp, rules] = await Promise.all([
		traces.length ? attempt("actor_rasp", () => reader.collector(databaseConfigId, raspActorQuery(databaseConfigId, end), { traces })) : Promise.resolve([] as Row[]),
		attempt("actor_rules", async () =>
			(
				await prisma.responseAction.findMany({
					where: { databaseConfigId, targetKind: "client_ip", target: { in: Array.from(new Set([value, network].filter(Boolean))) }, createdAt: { gte: new Date(end.getTime() - 7 * 86_400_000) } },
					orderBy: { createdAt: "desc" },
					take: SLV_LIMITS.actorRules,
					select: { id: true, createdAt: true, target: true, targetKind: true, outcome: true, ruleName: true, decidedBy: true, expiresAt: true },
				})
			).map((r) => ({ ...r, createdAt: r.createdAt.toISOString(), expiresAt: r.expiresAt ? r.expiresAt.toISOString() : null }) as Row)
		),
	]);
	return { at: end.toISOString(), kind, value, edge, rasp, rules, agent: undefined };
}

export function cachedActor(databaseConfigId: string, kind: ActorKind, value: string, now: () => Date = () => new Date(), reader?: LiveReader): Promise<ActorRaw> {
	return cached(`${databaseConfigId}|seclive|actor|${kind}|${value}`, SLV_CACHE_MS.actor, () => readActor(databaseConfigId, kind, value, now(), reader), now().getTime(), SLV_CACHE_MS.stale);
}

// ------------------------------------------------------------------ replay
//
// SHIELD: live map replay — the whole window once, as a compact time-bucketed
// series per node and link (replay.ts turns it into frames per viewer):
//
//   raw tier (windows up to 1 hour): one Edge aggregate over every request,
//     GROUP BY bucket, client network, country, kind, instance, app and
//     route; the top REPLAY_LIMITS.edgeTop client groups of the window keep
//     their names and the rest fold into "others" in the read itself (window
//     functions over the aggregate, one scan); LIMIT 80 BY bucket, 20,000
//     rows. One RASP aggregate (GROUP BY bucket, app, route, attack,
//     destination; LIMIT 40 BY bucket, 6,000 rows).
//   flagged tier (over 1 hour, at most 7 days): the same Edge aggregate over
//     flagged requests only (spans carrying a shield360.edge.event, the rows
//     the WAF events page reads), the same RASP aggregate, and Edge requests
//     per hour from the hourly span rollups (shield360_trace_rollup_1h,
//     GROUP BY hour, at most 200 rows) — never every raw request.
//
// Plus bounded, indexed Postgres reads: gateway calls in the window (the
// newest 5,000), response-rule actions (200), agents contained (50), rule
// set versions saved (50), what is installed and the rules engine's route ->
// app record. max_execution_time 10 on every ClickHouse read. Kept per
// environment, window and bucket: 30 s while the window is still filling, 5
// minutes once it has ended.

const bucketExpr = (column: string) => `intDiv(toUnixTimestamp(${column}) - {r_start:UInt64}, {r_step:UInt32})`;

/** Replay: Edge requests per bucket and node path, the long tail of client groups folded into "others". */
export function edgeReplayQuery(table: string, from: Date, to: Date, bucketMs: number, flaggedOnly: boolean): Built {
	const start = Math.floor(from.getTime() / 1000);
	const end = Math.ceil(to.getTime() / 1000);
	const step = Math.max(1, Math.round(bucketMs / 1000));
	const top = "{r_top:UInt32}";
	const flagged = flaggedOnly ? " AND has(Events.Name, 'shield360.edge.event')" : "";
	return {
		sql: `SELECT b, network, country, kind, instance, app, route, crawler, crawler_result,
			sum(r_requests) AS requests, sum(r_errors) AS errors, sum(r_blocked) AS blocked, sum(r_attacks) AS attacks, sum(r_flagged) AS flagged, sum(r_traps) AS traps
			FROM (
				SELECT b, if(rk <= ${top}, c_network, '${SLV_OTHER}') AS network, if(rk <= ${top}, c_country, '${SLV_OTHER}') AS country, if(rk <= ${top}, c_kind, '${SLV_OTHER}') AS kind,
					if(rk <= ${top}, c_crawler, '') AS crawler, if(rk <= ${top}, c_crawler_result, '') AS crawler_result,
					c_instance AS instance, c_app AS app, c_route AS route, r_requests, r_errors, r_blocked, r_attacks, r_flagged, r_traps
				FROM (
					SELECT *, dense_rank() OVER (ORDER BY total DESC, c_network, c_country, c_kind) AS rk
					FROM (
						SELECT *, sum(r_requests + (r_attacks + r_blocked + r_traps) * 5) OVER (PARTITION BY c_network, c_country, c_kind) AS total
						FROM (
							SELECT ${bucketExpr("Timestamp")} AS b, ${sa("shield360.edge.client.network")} AS c_network, ${sa("shield360.edge.geo.country")} AS c_country, ${sa("shield360.edge.client.kind")} AS c_kind,
								${INSTANCE} AS c_instance, ${sa("shield360.rasp.app")} AS c_app, ${sa("shield360.edge.route")} AS c_route,
								${sa("shield360.edge.bot.claim")} AS c_crawler, ${sa("shield360.edge.bot.result")} AS c_crawler_result,
								count() AS r_requests, countIf(${STATUS} >= 500) AS r_errors,
								countIf(${ANSWERED} AND notEmpty(${FINDINGS})) AS r_blocked,
								countIf(NOT (${ANSWERED}) AND ${WAF_HIT}) AS r_attacks,
								countIf(notEmpty(${FINDINGS})) AS r_flagged,
								countIf(${TRAP_HIT}) AS r_traps
							FROM ${table} WHERE ${SPAN_WINDOW} AND ${EDGE_SPANS}${flagged}
							GROUP BY b, c_network, c_country, c_kind, c_instance, c_app, c_route, c_crawler, c_crawler_result
						)
					)
				)
			)
			GROUP BY b, network, country, kind, instance, app, route, crawler, crawler_result
			ORDER BY b, requests DESC LIMIT ${REPLAY_LIMITS.edgePerBucket} BY b LIMIT ${REPLAY_LIMITS.edgeRows}`,
		params: { start, end, r_start: start, r_step: step, r_top: REPLAY_LIMITS.edgeTop, service: EDGE_SERVICE, traps: EDGE_RULES_OF.decoy },
	};
}

/** Replay: RASP findings per bucket, app, route, attack and (outbound and SSRF) destination. */
export function raspReplayQuery(databaseConfigId: string, from: Date, to: Date, bucketMs: number): { sql: string; params: Record<string, unknown> } {
	const start = Math.floor(from.getTime() / 1000);
	const step = Math.max(1, Math.round(bucketMs / 1000));
	return {
		sql: `SELECT ${bucketExpr("occurred_at")} AS b, app, route, attack, if(attack IN ('ssrf', 'outbound'), target, '') AS dest,
			sumIf(count, decision = 'blocked') AS blocked, sumIf(count, decision != 'blocked') AS monitored
			FROM ${COLLECTOR_TABLES.raspEvents} FINAL WHERE ${tenantPredicate(databaseConfigId)} AND occurred_at >= ${ch(from)} AND occurred_at <= ${ch(to)} AND ${RASP_NOT_TRAFFIC}
			GROUP BY b, app, route, attack, dest ORDER BY b, blocked + monitored DESC LIMIT ${REPLAY_LIMITS.raspPerBucket} BY b LIMIT ${REPLAY_LIMITS.raspRows}`,
		params: { r_start: start, r_step: step },
	};
}

/** Replay (over an hour): Edge requests per hour from the hourly span rollups. Never raw spans. */
export function trafficRollupQuery(table: string, from: Date, to: Date): Built {
	const hour = 3_600_000;
	return {
		sql: `SELECT toUnixTimestamp(hour) AS hour, sum(span_count) AS requests, sum(error_count) AS errors
			FROM ${siblingTableFor(table, ROLLUP_HOURLY_TABLE)}
			WHERE hour >= toDateTime({h_from:UInt32}, 'UTC') AND hour < toDateTime({h_to:UInt32}, 'UTC') AND ServiceName = {service:String}
			GROUP BY hour ORDER BY hour LIMIT ${REPLAY_LIMITS.trafficHours}`,
		params: { h_from: Math.floor(from.getTime() / hour) * (hour / 1000), h_to: Math.ceil(to.getTime() / hour) * (hour / 1000), service: EDGE_SERVICE },
	};
}

const bucketIndex = (at: number, from: number, bucketMs: number) => Math.floor((at - from) / bucketMs);

export async function readReplay(databaseConfigId: string, window: ReplayWindow, bucketMs: number, reader: LiveReader = defaultLiveReader, now: number = Date.now()): Promise<ReplayRaw> {
	const from = new Date(window.from);
	// Nothing is read past now.
	const to = new Date(Math.min(window.to, Math.max(window.from + 1_000, now)));
	const tier = replayTierOf(window.to - window.from);
	const frames = Math.max(1, Math.ceil((window.to - window.from) / bucketMs));
	const inWindow = { gte: from, lte: to };
	const [edge, rasp, traffic, agents, responses, kills, ruleChanges, setup, appRoutes] = await Promise.all([
		attempt("replay_edge", async () =>
			(await reader.traces(databaseConfigId, (t) => edgeReplayQuery(t, from, to, bucketMs, tier === "flagged"))).map((r): ReplayEdgeRow => ({ ...toEdgeAgg(r), kind: str(r.kind) || "unknown", b: n(r.b) }))
		),
		attempt("replay_rasp", async () => {
			const q = raspReplayQuery(databaseConfigId, from, to, bucketMs);
			return (await reader.collector(databaseConfigId, q.sql, q.params)).map((r): ReplayRaspRow => ({ ...toRaspAgg(r), b: n(r.b) }));
		}),
		tier === "flagged"
			? attempt("replay_traffic", async () =>
					(await reader.traces(databaseConfigId, (t) => trafficRollupQuery(t, from, to))).map((r): ReplayTrafficRow => ({ at: n(r.hour) * 1000, requests: n(r.requests), errors: n(r.errors) }))
				)
			: Promise.resolve(undefined),
		attempt("replay_agents", async () =>
			prisma.gatewayAction.findMany({
				where: { databaseConfigId, createdAt: inWindow },
				orderBy: { createdAt: "desc" },
				take: REPLAY_LIMITS.agentCalls,
				select: { createdAt: true, agentId: true, agentName: true, appName: true, tool: true, status: true },
			})
		),
		attempt("replay_responses", async () =>
			prisma.responseAction.findMany({
				where: { databaseConfigId, createdAt: inWindow },
				orderBy: { createdAt: "desc" },
				take: REPLAY_LIMITS.responses,
				select: { id: true, createdAt: true, targetKind: true, target: true, outcome: true, ruleName: true },
			})
		),
		attempt("replay_kills", async () =>
			prisma.agentAuthorizationProfile.findMany({
				where: { databaseConfigId, killedAt: inWindow },
				orderBy: { killedAt: "desc" },
				take: REPLAY_LIMITS.kills,
				select: { agentId: true, killedAt: true, agent: { select: { name: true } } },
			})
		),
		attempt("replay_rule_changes", async () =>
			prisma.securityRuleSetVersion.findMany({
				where: { databaseConfigId, createdAt: inWindow },
				orderBy: { createdAt: "desc" },
				take: REPLAY_LIMITS.ruleChanges,
				select: { id: true, version: true, change: true, source: true, createdAt: true },
			})
		),
		attempt("replay_setup", async () => {
			const [edgeInstances, raspApps, agentsKnown] = await Promise.all([
				prisma.edgeInstance.count({ where: { databaseConfigId } }),
				prisma.raspSetting.count({ where: { databaseConfigId } }),
				prisma.agentIdentity.count({ where: { databaseConfigId } }),
			]);
			return { edge: edgeInstances > 0, rasp: raspApps > 0, gateway: agentsKnown > 0 };
		}),
		attempt("replay_routes", async () => {
			const row = await prisma.securityRuleSetVersion.findFirst({ where: { databaseConfigId }, orderBy: { version: "desc" }, select: { appRoutes: true } });
			return storedAppRoutes(row?.appRoutes ?? {});
		}),
	]);

	// Gateway calls by bucket, agent, tool and app.
	let agentRows: ReplayAgentRow[] | null = null;
	if (agents) {
		const rows = new Map<string, ReplayAgentRow>();
		for (const c of agents as { createdAt: Date; agentId: string; agentName: string; appName: string | null; tool: string; status: string }[]) {
			const b = bucketIndex(c.createdAt.getTime(), window.from, bucketMs);
			if (b < 0 || b >= frames) continue;
			const app = c.appName ?? "";
			const key = `${b}\u0001${c.agentId}\u0001${c.tool}\u0001${app}`;
			const row = rows.get(key) ?? { b, agentId: c.agentId, agentName: c.agentName, tool: c.tool, calls: 0, denied: 0, failed: 0, waiting: 0, ...(app ? { app } : {}) };
			row.calls += 1;
			if (c.status === "denied") row.denied += 1;
			else if (c.status === "failed") row.failed += 1;
			else if (c.status === "awaiting_approval") row.waiting += 1;
			if (!row.agentName && c.agentName) row.agentName = c.agentName;
			rows.set(key, row);
		}
		agentRows = Array.from(rows.values());
	}

	const events: ReplayEventRaw[] | null = responses === null && kills === null && ruleChanges === null ? null : [];
	if (events) {
		for (const r of responses ?? []) events.push({ id: r.id, at: r.createdAt.toISOString(), kind: "response", subject: r.target, targetKind: r.targetKind, detail: `${r.outcome}${r.ruleName ? ` · ${r.ruleName}` : ""}` });
		for (const k of (kills ?? []) as { agentId: string; killedAt: Date | null; agent?: { name: string | null } | null }[]) {
			if (k.killedAt) events.push({ id: k.agentId, at: k.killedAt.toISOString(), kind: "containment", subject: k.agent?.name || k.agentId, agentId: k.agentId, detail: "" });
		}
		for (const v of ruleChanges ?? []) events.push({ id: v.id, at: v.createdAt.toISOString(), kind: "rule_change", subject: `v${v.version}`, detail: `${v.change}${v.source ? ` · ${v.source}` : ""}` });
	}

	return {
		at: new Date(now).toISOString(),
		from: window.from,
		to: window.to,
		bucketMs,
		tier,
		edge,
		rasp,
		agents: agentRows,
		...(traffic !== undefined ? { traffic } : {}),
		events,
		setup,
		appRoutes,
		truncated: {
			edge: (edge?.length ?? 0) >= REPLAY_LIMITS.edgeRows,
			rasp: (rasp?.length ?? 0) >= REPLAY_LIMITS.raspRows,
			agents: ((agents as unknown[] | null)?.length ?? 0) >= REPLAY_LIMITS.agentCalls,
		},
	};
}

/** One replay per environment, window and bucket, shared by every viewer of it. */
export function cachedReplay(databaseConfigId: string, window: ReplayWindow, bucketMs: number, reader?: LiveReader, now: number = Date.now()): Promise<ReplayRaw> {
	const settled = window.to < now - 2 * bucketMs;
	return cached(
		`${databaseConfigId}|seclive|replay|${window.from}|${window.to}|${bucketMs}`,
		settled ? REPLAY_CACHE_MS.settled : REPLAY_CACHE_MS.recent,
		() => readReplay(databaseConfigId, window, bucketMs, reader, now),
		now,
		REPLAY_CACHE_MS.stale
	);
}
