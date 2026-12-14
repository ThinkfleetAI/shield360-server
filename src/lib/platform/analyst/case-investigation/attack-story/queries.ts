import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { tenantPredicate } from "@/lib/platform/collector/tenant";

// SHIELD: AI attack story — the reads, as SQL with bound parameters. Pure.
//
// Prod ClickHouse is small, so every read is bounded: the story's window
// around the case (a few hours), few columns, and a LIMIT. The client's
// requests are read by one bound address or network; the spans and events
// under them by a bounded list of their trace ids. No read selects a request
// value, a statement, a prompt or a body.

export type Built = { sql: string; params: Record<string, unknown> };
export type StoryWindow = { start: Date; end: Date };

export const STORY_READ_LIMITS = { clients: 10, requests: 300, traces: 100, spans: 400, events: 50, services: 20 } as const;
export const STORY_QUERY_SETTINGS = { max_execution_time: 15 };

const EDGE_EVENT = "shield360.edge.event";
const EDGE_USAGE_EVENT = "shield360.edge.ai.usage";
const attr = (key: string) => `SpanAttributes['${key}']`;
const STATUS = attr("http.response.status_code");
const PATH = attr("shield360.edge.path");
const IP = attr("shield360.edge.client.ip");
const NETWORK = attr("shield360.edge.client.network");
const TIME = "Timestamp >= toDateTime64({start:UInt64}, 9) AND Timestamp <= toDateTime64({end:UInt64}, 9)";

/** A time as the collector tables compare it (as lib/platform/collector/queries.ts ch). */
const ch = (date: Date) => `parseDateTimeBestEffort('${date.toISOString().slice(0, 19).replace("T", " ")}')`;

const seconds = (w: StoryWindow) => ({ start: Math.floor(w.start.getTime() / 1000), end: Math.ceil(w.end.getTime() / 1000) });

const edgeEvents = `arrayFilter((a, n) -> n = '${EDGE_EVENT}', Events.Attributes, Events.Name)`;

/** Edge clients in the window with anything suspicious about them, most suspicious first. */
export function buildClientsQuery(table: string, w: StoryWindow): Built {
	const sql = `SELECT if(${IP} != '', ${IP}, ${NETWORK}) AS client, any(${NETWORK}) AS network, count() AS requests,
		countIf(${STATUS} = '404') AS not_found, uniqExactIf(${PATH}, ${STATUS} = '404') AS paths_404,
		countIf(${STATUS} IN ('401', '403') AND ${attr("shield360.edge.answered")} = 'false') AS auth_failures,
		sum(arrayCount((n, a) -> n = '${EDGE_EVENT}' AND startsWith(a['shield360.edge.rule'], 'waf.'), Events.Name, Events.Attributes)) AS waf,
		sum(arrayCount(n -> n = '${EDGE_EVENT}', Events.Name)) AS edge_events,
		any(${attr("shield360.edge.client.kind")}) AS kind, any(${attr("shield360.edge.geo.country")}) AS country
		FROM ${table}
		WHERE ${TIME} AND ${attr("shield360.edge.request_id")} != ''
		GROUP BY client HAVING client != '' AND (edge_events > 0 OR paths_404 >= 10 OR auth_failures >= 5)
		ORDER BY waf * 5 + edge_events * 2 + auth_failures + paths_404 DESC LIMIT ${STORY_READ_LIMITS.clients}`;
	return { sql, params: seconds(w) };
}

/** The columns of an Edge request span the story reads. */
const REQUEST_COLUMNS = `toString(Timestamp) AS time, TraceId AS trace_id, SpanId AS span_id, ServiceName AS service, Duration AS duration,
		${attr("http.request.method")} AS method,
		if(${attr("http.route")} != '', ${attr("http.route")}, ${attr("shield360.edge.route")}) AS route,
		${STATUS} AS status, ${PATH} AS path, ${attr("shield360.edge.answered")} AS answered,
		${attr("shield360.edge.client.kind")} AS client_kind, ${attr("shield360.edge.geo.country")} AS country,
		arrayFirst(x -> x != '', arrayMap(a -> a['shield360.agent.model_key'], Events.Attributes)) AS agent_key,
		arrayMap(a -> a['shield360.edge.rule'], ${edgeEvents}) AS edge_rules,
		arrayMap(a -> a['shield360.edge.decision'], ${edgeEvents}) AS edge_decisions,
		arrayMap(a -> a['shield360.edge.waf.attacks'], ${edgeEvents}) AS edge_attacks,
		arraySum(arrayMap((a, n) -> if(n = '${EDGE_USAGE_EVENT}', toFloat64OrZero(a['shield360.edge.cost_usd']), 0), Events.Attributes, Events.Name)) AS ai_cost,
		arraySum(arrayMap((a, n) -> if(n = '${EDGE_USAGE_EVENT}', toFloat64OrZero(a['gen_ai.usage.input_tokens']) + toFloat64OrZero(a['gen_ai.usage.output_tokens']), 0), Events.Attributes, Events.Name)) AS ai_tokens`;

/** One client's requests through Edge in the window, oldest first. */
export function buildClientRequestsQuery(table: string, w: StoryWindow, client: { value: string; byAddress: boolean }): Built {
	const column = client.byAddress ? IP : NETWORK;
	const sql = `SELECT ${REQUEST_COLUMNS}
		FROM ${table}
		WHERE ${TIME} AND ${attr("shield360.edge.request_id")} != '' AND ${column} = {client:String}
		ORDER BY Timestamp LIMIT ${STORY_READ_LIMITS.requests}`;
	return { sql, params: { ...seconds(w), client: client.value } };
}

/** SHIELD: investigation — the Edge requests of a bounded list of traces (a signed-in user's), oldest first. */
export function buildTraceRequestsQuery(table: string, w: StoryWindow, traceIds: string[]): Built {
	const sql = `SELECT ${REQUEST_COLUMNS}
		FROM ${table}
		WHERE ${TIME} AND ${attr("shield360.edge.request_id")} != '' AND TraceId IN {traces:Array(String)}
		ORDER BY Timestamp LIMIT ${STORY_READ_LIMITS.requests}`;
	return { sql, params: { ...seconds(w), traces: traceIds.slice(0, STORY_READ_LIMITS.traces) } };
}

/** SHIELD: investigation — the traces in which the app named this signed-in user (enduser.id), newest first. */
export function buildUserTracesQuery(table: string, w: StoryWindow, user: string): Built {
	const sql = `SELECT TraceId AS trace_id, max(Timestamp) AS last
		FROM ${table}
		WHERE ${TIME} AND ${attr("enduser.id")} = {user:String}
		GROUP BY trace_id ORDER BY last DESC LIMIT ${STORY_READ_LIMITS.traces}`;
	return { sql, params: { ...seconds(w), user } };
}

/** The app's own spans under those requests: services, database calls, model and tool calls. */
export function buildTraceSpansQuery(table: string, w: StoryWindow, traceIds: string[]): Built {
	const sql = `SELECT toString(Timestamp) AS time, TraceId AS trace_id, SpanId AS span_id, ServiceName AS service, SpanName AS name,
		SpanKind AS span_kind, Duration AS duration, StatusCode AS status_code,
		if(${attr("db.system")} != '', ${attr("db.system")}, ${attr("db.system.name")}) AS db_system, ${attr("db.operation.name")} AS db_operation,
		${attr("gen_ai.operation.name")} AS ai_operation, if(${attr("gen_ai.tool.name")} != '', ${attr("gen_ai.tool.name")}, ${attr("gen_ai.tool.call.name")}) AS tool,
		${attr("mcp.method.name")} AS mcp_method, ${attr("mcp.server.name")} AS mcp_server, ${attr("gen_ai.agent.name")} AS agent_name,
		${attr("shield360.agent.model_key")} AS agent_key, ${attr("gen_ai.request.model")} AS model,
		toFloat64OrZero(${attr("gen_ai.usage.input_tokens")}) AS input_tokens, toFloat64OrZero(${attr("gen_ai.usage.output_tokens")}) AS output_tokens,
		toFloat64OrZero(${attr("gen_ai.usage.cost")}) AS ai_cost
		FROM ${table}
		WHERE ${TIME} AND TraceId IN {traces:Array(String)} AND ${attr("shield360.edge.request_id")} = ''
		ORDER BY Timestamp LIMIT ${STORY_READ_LIMITS.spans}`;
	return { sql, params: { ...seconds(w), traces: traceIds.slice(0, STORY_READ_LIMITS.traces) } };
}

/** Each reached service's server time in the window: what the client's share of its compute is measured against. */
export function buildServiceTimeQuery(table: string, w: StoryWindow, services: string[]): Built {
	const sql = `SELECT ServiceName AS service, sum(Duration) AS duration_ns, count() AS requests
		FROM ${table}
		WHERE ${TIME} AND ServiceName IN {services:Array(String)} AND SpanKind IN ('SPAN_KIND_SERVER', 'Server')
		GROUP BY service LIMIT ${STORY_READ_LIMITS.services}`;
	return { sql, params: { ...seconds(w), services: services.slice(0, STORY_READ_LIMITS.services) } };
}

/** RASP events under the client's requests. Collector tables carry the tenant's predicate. */
export function buildRaspQuery(tenantId: string, w: StoryWindow, traceIds: string[]): Built {
	const sql = `SELECT event_id, toString(occurred_at) AS occurred, app, attack, rule, decision, sink, route, method, count, trace_id
		FROM ${COLLECTOR_TABLES.raspEvents} FINAL
		WHERE ${tenantPredicate(tenantId)} AND occurred_at >= ${ch(w.start)} AND occurred_at <= ${ch(w.end)} AND trace_id IN {traces:Array(String)}
		ORDER BY occurred_at LIMIT ${STORY_READ_LIMITS.events}`;
	return { sql, params: { traces: traceIds.slice(0, STORY_READ_LIMITS.traces) } };
}

/** AI security events (injection, tool permission, sensitive output) under the client's requests. */
export function buildAiSecurityQuery(tenantId: string, w: StoryWindow, traceIds: string[]): Built {
	const sql = `SELECT event_id, toString(occurred_at) AS occurred, app, check_name, kind, action, tool, server, count, trace_id
		FROM ${COLLECTOR_TABLES.aiSecurityEvents} FINAL
		WHERE ${tenantPredicate(tenantId)} AND occurred_at >= ${ch(w.start)} AND occurred_at <= ${ch(w.end)} AND trace_id IN {traces:Array(String)}
		ORDER BY occurred_at LIMIT ${STORY_READ_LIMITS.events}`;
	return { sql, params: { traces: traceIds.slice(0, STORY_READ_LIMITS.traces) } };
}

/** The story's window: hours either side of the case's reference time, never past now. */
export function storyWindow(reference: Date, hours: number, now: Date): StoryWindow {
	const span = hours * 3_600_000;
	const end = Math.min(reference.getTime() + span, now.getTime());
	return { start: new Date(reference.getTime() - span), end: new Date(Math.max(end, reference.getTime())) };
}
