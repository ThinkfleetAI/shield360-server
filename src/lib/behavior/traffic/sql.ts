import { DEFAULT_TRACES_TABLE } from "@/lib/platform/clickhouse/endpoint";
import { ROLLUP_HOURLY_TABLE } from "@/lib/platform/telemetry/trace-rollups/schema";
import { EDGE_SERVICE } from "@/lib/security/edge-traffic/shared";
import { DAY_MS, HOUR_MS } from "@/lib/behavior/traffic/shared";

// SHIELD: behavior learning — every ClickHouse read the learner makes, and
// the budget that bounds them. Prod ClickHouse is small and busy with ingest,
// so the learner never scans raw spans over a long window:
//
//   rollup     apps and routes the apps report themselves, from the hourly
//              span rollups (shield360_trace_rollup_1h): a few rows an hour.
//              The first run reads up to READ_LIMITS.rollupDays of them to
//              learn the weekly shape at once; later runs read only the hours
//              since the last one.
//   edge       Edge's request spans, grouped, for the run's window only (at
//              most READ_LIMITS.rawWindowMs, normally one 10-minute window)
//   sequences  the routes each client network took in that window
//   agents     agent and tool spans in that window
//
// Every read is readonly, stopped after max_execution_time seconds, refused
// past max_rows_to_read (read_overflow_mode=throw: a partial answer would be a
// wrong rate) and row-limited. Fixed SQL with bound parameters; nothing a
// person typed is interpolated. read-bounds.test.ts holds these to it.

export const READ_LIMITS = {
	/** Raw span reads never cover more than this. */
	rawWindowMs: HOUR_MS,
	/** The rollup bootstrap's reach. */
	rollupDays: 28,
	maxExecutionTimeSeconds: 10,
	maxRowsToRead: 5_000_000,
	edgeGroups: 5000,
	sequenceClients: 1000,
	sequenceSteps: 40,
	agentTraces: 2000,
	toolSteps: 32,
	routesPerHour: 50,
	rollupRows: 40_000,
	/** Reads one environment's run may make. */
	queriesPerRun: 6,
} as const;

export const READ_SETTINGS = {
	readonly: "1",
	max_execution_time: READ_LIMITS.maxExecutionTimeSeconds,
	max_rows_to_read: String(READ_LIMITS.maxRowsToRead),
	read_overflow_mode: "throw",
} as const;

export type Sql = { sql: string; params: Record<string, unknown>; kind: "rollup" | "raw"; windowMs: number };
export type Window = { from: number; to: number };

export class ReadBoundError extends Error {}

/** The window a raw read may cover: refused when it is empty or longer than READ_LIMITS.rawWindowMs. */
export function rawWindow(w: Window): Window {
	if (!(w.to > w.from) || w.to - w.from > READ_LIMITS.rawWindowMs) throw new ReadBoundError("raw read window out of bounds");
	return w;
}

const sa = (k: string) => `SpanAttributes['${k}']`;
const STATUS = `toUInt16OrZero(${sa("http.response.status_code")})`;
const CLASS = `multiIf(${STATUS} >= 500, '5xx', ${STATUS} >= 400, '4xx', ${STATUS} >= 300, '3xx', ${STATUS} > 0, '2xx', '')`;
const IP = sa("shield360.edge.client.ip");
/**
 * The client as a network, never a full address: Edge's own /24 (IPv4) or
 * /48 (IPv6) when it sends one, else the address cut to it here. Learned
 * profiles keep networks only (data minimisation).
 */
export const NETWORK_SQL = `if(${sa("shield360.edge.client.network")} != '', ${sa("shield360.edge.client.network")}, multiIf(isIPv4String(${IP}), concat(IPv4NumToString(bitAnd(IPv4StringToNum(${IP}), 4294967040)), '/24'), isIPv6String(${IP}), concat(cutIPv6(IPv6StringToNum(${IP}), 10, 0), '/48'), ''))`;
const EDGE_WHERE = `Timestamp >= fromUnixTimestamp64Milli({from:Int64}) AND Timestamp < fromUnixTimestamp64Milli({to:Int64}) AND ServiceName = {edge:String} AND SpanKind IN ('Server', 'SPAN_KIND_SERVER')`;
const APP = `${sa("shield360.rasp.app")}`;
const ROUTE = `if(${sa("shield360.edge.route")} != '', ${sa("shield360.edge.route")}, '/')`;

/** HTTP routes the apps report: "GET /orders/{id}". Client spans ("GET") and internal spans are left out. */
const HTTP_SPAN = `match(SpanName, '^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS) /')`;

/** Requests and errors per hour, app and route, from the hourly rollups. */
export function rollupQuery(w: Window): Sql {
	const from = Math.floor(w.from / HOUR_MS) * HOUR_MS;
	const to = Math.floor(w.to / HOUR_MS) * HOUR_MS;
	if (!(to > from) || to - from > READ_LIMITS.rollupDays * DAY_MS) throw new ReadBoundError("rollup window out of bounds");
	return {
		kind: "rollup",
		windowMs: to - from,
		sql: `SELECT
	toUnixTimestamp(hour) AS hour,
	ServiceName AS app,
	SpanName AS route,
	sum(span_count) AS requests,
	sum(error_count) AS errors
FROM ${ROLLUP_HOURLY_TABLE}
WHERE hour >= toDateTime({from:UInt32}, 'UTC') AND hour < toDateTime({to:UInt32}, 'UTC')
	AND is_coding_agent = 0 AND ServiceName != {edge:String} AND ${HTTP_SPAN}
GROUP BY hour, app, route
ORDER BY hour, requests DESC
LIMIT ${READ_LIMITS.routesPerHour} BY hour
LIMIT {limit:UInt32}`,
		params: { from: from / 1000, to: to / 1000, edge: EDGE_SERVICE, limit: READ_LIMITS.rollupRows },
	};
}

/** Edge requests in the window, grouped by everything a profile keeps a distribution of. */
export function edgeQuery(w: Window): Sql {
	const { from, to } = rawWindow(w);
	return {
		kind: "raw",
		windowMs: to - from,
		sql: `SELECT
	${APP} AS app,
	${ROUTE} AS route,
	${NETWORK_SQL} AS network,
	${sa("shield360.edge.client.kind")} AS client_type,
	${sa("shield360.edge.geo.country")} AS country,
	${sa("shield360.edge.as.number")} AS asn,
	upper(${sa("http.request.method")}) AS method,
	${CLASS} AS status,
	count() AS requests
FROM ${DEFAULT_TRACES_TABLE}
WHERE ${EDGE_WHERE}
GROUP BY app, route, network, client_type, country, asn, method, status
ORDER BY requests DESC
LIMIT {limit:UInt32}`,
		params: { from, to, edge: EDGE_SERVICE, limit: READ_LIMITS.edgeGroups },
	};
}

/** The routes each client network took in the window, in time order (at most READ_LIMITS.sequenceSteps each). */
export function sequenceQuery(w: Window): Sql {
	const { from, to } = rawWindow(w);
	return {
		kind: "raw",
		windowMs: to - from,
		sql: `SELECT
	${NETWORK_SQL} AS network,
	any(${sa("shield360.edge.client.kind")}) AS client_type,
	arrayMap(x -> x.2, arraySort(x -> x.1, groupArray(${READ_LIMITS.sequenceSteps})((toUnixTimestamp64Milli(Timestamp), concat(${APP}, ' ', ${ROUTE}))))) AS path
FROM ${DEFAULT_TRACES_TABLE}
WHERE ${EDGE_WHERE}
GROUP BY network
HAVING network != '' AND length(path) > 1
ORDER BY count() DESC
LIMIT {limit:UInt32}`,
		params: { from, to, edge: EDGE_SERVICE, limit: READ_LIMITS.sequenceClients },
	};
}

const AGENT = `if(${sa("gen_ai.agent.name")} != '', ${sa("gen_ai.agent.name")}, if(SpanName LIKE 'invoke_agent%', trim(substring(SpanName, 13)), ''))`;
const TOOL = `if(SpanName LIKE 'execute_tool%', if(${sa("gen_ai.tool.name")} != '', ${sa("gen_ai.tool.name")}, trim(substring(SpanName, 13))), '')`;

/**
 * Agent runs in the window: per trace, the agent, its tools in order and its
 * model. Only spans named by the GenAI conventions (invoke_agent, execute_tool)
 * are read, so the attribute map is read for those rows alone.
 */
export function agentQuery(w: Window): Sql {
	const { from, to } = rawWindow(w);
	return {
		kind: "raw",
		windowMs: to - from,
		sql: `SELECT
	TraceId AS trace,
	anyIf(${AGENT}, ${AGENT} != '') AS agent,
	arrayMap(x -> x.2, arraySort(x -> x.1, groupArrayIf(${READ_LIMITS.toolSteps})((toUnixTimestamp64Milli(Timestamp), ${TOOL}), ${TOOL} != ''))) AS tools,
	anyIf(${sa("gen_ai.request.model")}, ${sa("gen_ai.request.model")} != '') AS model,
	countIf(StatusCode IN ('Error', 'STATUS_CODE_ERROR', 'ERROR')) AS errors
FROM ${DEFAULT_TRACES_TABLE}
WHERE Timestamp >= fromUnixTimestamp64Milli({from:Int64}) AND Timestamp < fromUnixTimestamp64Milli({to:Int64})
	AND (SpanName LIKE 'invoke_agent%' OR SpanName LIKE 'execute_tool%')
GROUP BY trace
HAVING agent != ''
LIMIT {limit:UInt32}`,
		params: { from, to, limit: READ_LIMITS.agentTraces },
	};
}
