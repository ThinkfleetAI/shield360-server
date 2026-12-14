import { dataCollector, intelligenceDataCollector, OTEL_LOGS_TABLE_NAME } from "@/lib/platform/common";
import { readWafEventsOfTrace } from "@/lib/security/runtime-events/read";
import type { WafEventRow } from "@/lib/security/runtime-events/shared";
import { isMissingTable } from "@/lib/platform/clickhouse/errors";
import { ch } from "@/lib/platform/collector/queries";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { traceIdOf } from "@/lib/platform/collector/trace-ids";
import { cleanEvidenceText, cleanMachineText, MAX_RASP_OPERATION_LENGTH, MAX_RASP_PAYLOAD_LENGTH } from "@/lib/platform/retention/events";
import { queryScopedTracesSql, traceReadScope } from "@/lib/platform/traces/clickhouse-read";
import {
	ATTEMPT_LIMIT,
	ATTEMPT_PAYLOAD_PREVIEW,
	type AttackAttempt,
	type AttackAttempts,
	assembleRequestSteps,
	buildAppCandidatesQuery,
	buildEdgeCandidatesQuery,
	buildSessionQuery,
	buildTraceSpansQuery,
	eventLookupWindow,
	isoOfClickHouse,
	pickRequest,
	SESSION_AROUND_MS,
	TRACE_AROUND_MS,
	sessionClient,
	toAiDetail,
	toRaspDetail,
	toSessionRequests,
	toSpanRow,
	type SecurityEventDetail,
	type SecurityEventQuery,
	type SecurityEventReplay,
	type SpanRow,
} from "@/lib/security/event-replay/shared";
import { consoleLog } from "@/utils/log";
// SHIELD: content capture — what Edge captured of the request, where the environment opted in.
import { readCapturedRequests } from "@/lib/platform/capture/read";

// SHIELD: security event replay — the event from its collector table (with
// the tenant's predicate, its id and app as bound parameters, inside a time
// window), then the request and the client's session from the environment's
// own otel_traces (the database is the tenant boundary). The route resolves
// the environment and decides what the caller may see; nothing here trusts
// the request for either.

type Row = Record<string, unknown>;
const SETTINGS = { max_execution_time: 20 };
const SNIPPET_MAX = 64;

async function readCollectorRows(query: string, tenantId: string, params: Record<string, unknown>): Promise<Row[] | null> {
	if (!query.includes(tenantPredicate(tenantId))) throw new Error("A collector query was about to run without its tenant filter.");
	const { data, err } = await intelligenceDataCollector({ query, query_params: params }, "query", tenantId);
	if (err) {
		// No table yet: nothing was ever reported, so there is no such event.
		if (isMissingTable(err)) return null;
		throw new Error(typeof err === "string" ? err : "ClickHouse query failed");
	}
	return (Array.isArray(data) ? data : []) as Row[];
}

/** The query for one event, built without running it so its shape is tested on its own. */
export function securityEventQuery(tenantId: string, q: SecurityEventQuery, options: { withSnippet: boolean }, now = new Date()): { sql: string; params: Record<string, unknown> } {
	const window = eventLookupWindow(q, now);
	const t = tenantPredicate(tenantId);
	const app = q.app ? " AND app = {app:String}" : "";
	const where = `WHERE ${t}${app} AND occurred_at >= ${ch(window.start)} AND occurred_at <= ${ch(window.end)} AND event_id = {id:String}`;
	const params: Record<string, unknown> = { id: q.id, ...(q.app ? { app: q.app } : {}) };
	if (q.source === "rasp") {
		const snippet = options.withSnippet ? "if(snippet != '' AND snippet_expires_at > now(), snippet, '')" : "''";
		// SHIELD: attack evidence — the input and the operation, read only where content is stored, and never once expired.
		const payload = options.withSnippet ? contentColumn("payload") : "''";
		const operation = options.withSnippet ? contentColumn("operation") : "''";
		return {
			sql: `SELECT event_id, toString(occurred_at) AS occurred, app, attack, rule, decision, mode, sink, source, input_key, route, method, framework, cve,
				config_version, language, target, count, trace_id, behavior_shape, profile_version, ${snippet} AS snippet,
				${payload} AS payload, ${operation} AS operation, location FROM ${COLLECTOR_TABLES.raspEvents} FINAL ${where} ORDER BY occurred_at DESC LIMIT 1`,
			params,
		};
	}
	return {
		sql: `SELECT event_id, toString(occurred_at) AS occurred, app, check_name, kind, mode, action, source, tool, server, rules, detail, count, trace_id
			FROM ${COLLECTOR_TABLES.aiSecurityEvents} FINAL ${where} ORDER BY occurred_at DESC LIMIT 1`,
		params,
	};
}

/** SHIELD: attack evidence — a content column as read: empty once its period (the snippet's) has passed. */
const contentColumn = (name: "payload" | "operation", max?: number) => {
	const value = max ? `substring(${name}, 1, ${max})` : name;
	return `if(${name} != '' AND snippet_expires_at > now(), ${value}, '')`;
};

/** SHIELD: attack evidence — kept content masked again on the way out (as the snippet), or null. */
const evidenceOut = (raw: unknown, max: number, storesContent: boolean): string | null =>
	storesContent && typeof raw === "string" && raw.trim() ? cleanEvidenceText(raw, { maskPii: true }, max) || null : null;

/**
 * SHIELD: attack evidence — the runtime protection events of these requests
 * (by trace id) in the window, oldest first, one more than shown. The
 * tenant's predicate, the window and the ids bound every scan; the input
 * only where content is stored, and only its start.
 */
export function attemptsQuery(tenantId: string, traceIds: string[], window: { start: Date; end: Date }, options: { withPayload: boolean }): { sql: string; params: Record<string, unknown> } {
	const payload = options.withPayload ? contentColumn("payload", ATTEMPT_PAYLOAD_PREVIEW) : "''";
	return {
		sql: `SELECT event_id, toString(occurred_at) AS occurred, app, attack, rule, decision, sink, input_key, route, method, trace_id, ${payload} AS payload
			FROM ${COLLECTOR_TABLES.raspEvents} FINAL WHERE ${tenantPredicate(tenantId)} AND occurred_at >= ${ch(window.start)} AND occurred_at <= ${ch(window.end)}
			AND trace_id IN {traces:Array(String)} ORDER BY occurred_at ASC LIMIT ${ATTEMPT_LIMIT + 1}`,
		params: { traces: traceIds },
	};
}

/**
 * SHIELD: security event page — an Edge event from the environment's own
 * otel_traces: the request's Edge events (by its trace id), a block first.
 */
async function readWafEvent(databaseConfigId: string, q: SecurityEventQuery, now: Date): Promise<SecurityEventDetail | null> {
	const matches = await readWafEventsOfTrace(databaseConfigId, q.id, eventLookupWindow(q, now));
	const picked = (q.app ? matches.filter((r) => r.app === q.app) : matches);
	const row = picked.find((r) => r.decision === "blocked") ?? picked[0];
	if (!row) return null;
	const occurredAt = isoOfClickHouse(row.time);
	if (!occurredAt) return null;
	return { source: "waf", eventId: q.id, app: row.app, occurredAt, traceId: row.traceId || q.id, rasp: null, ai: null, waf: { row, matches: picked } };
}

export async function readSecurityEvent(tenantId: string, q: SecurityEventQuery, storesContent: boolean, now = new Date()): Promise<SecurityEventDetail | null> {
	if (q.source === "waf") return readWafEvent(tenantId, q, now);
	const { sql, params } = securityEventQuery(tenantId, q, { withSnippet: storesContent }, now);
	const rows = await readCollectorRows(sql, tenantId, params);
	const row = rows?.[0];
	if (!row) return null;
	const occurredAt = isoOfClickHouse(row.occurred);
	if (!occurredAt) return null;
	const base = { source: q.source, eventId: q.id, app: String(row.app ?? ""), occurredAt, traceId: traceIdOf(row.trace_id) };
	if (q.source === "rasp") {
		const raw = typeof row.snippet === "string" ? row.snippet : "";
		// Masked again on the way out, as the decision queue does.
		const snippet = storesContent && raw ? cleanMachineText(raw, { maskPii: true }, SNIPPET_MAX) || null : null;
		// SHIELD: attack evidence — the input and the operation it reached, masked again likewise.
		const evidence = { payload: evidenceOut(row.payload, MAX_RASP_PAYLOAD_LENGTH, storesContent), operation: evidenceOut(row.operation, MAX_RASP_OPERATION_LENGTH, storesContent) };
		return { ...base, rasp: toRaspDetail(row, snippet, evidence), ai: null };
	}
	return { ...base, rasp: null, ai: toAiDetail(row) };
}

async function readSpans(databaseConfigId: string, build: (table: string) => { sql: string; params: Record<string, unknown> }): Promise<SpanRow[]> {
	const scope = await traceReadScope(databaseConfigId);
	const { sql, params } = build(scope.table);
	const { data, err } = await queryScopedTracesSql(sql, scope, databaseConfigId, { query_params: params, clickhouse_settings: SETTINGS });
	if (err) throw new Error(typeof err === "string" ? err : "Traces could not be read.");
	return ((Array.isArray(data) ? data : []) as Row[]).map(toSpanRow);
}

export type ReplayAccess = {
	/** May read Edge's events (Data protection, as Runtime events). */
	edge: boolean;
	/** May read the app's spans (Traces). */
	spans: boolean;
	/** May see full client addresses (may change the firewall). */
	clientIps: boolean;
	storesContent: boolean;
	/** SHIELD: content capture — the environment captures request and response contents (read only with `edge`). */
	capturesContent?: boolean;
	/** SHIELD: security event page — may read the app's logs (Logs): the request's log lines are shown. */
	logs?: boolean;
};

/** SHIELD: security event page — how many of the request's log lines are shown, and how much of each. */
export const REQUEST_LOG_LIMIT = 200;
const REQUEST_LOG_BODY = 2000;

/** The query for one trace's log lines, built without running it so its shape is tested on its own. */
export function requestLogsQuery(traceId: string, at: Date): { sql: string; params: Record<string, unknown> } {
	const s = (d: number) => Math.floor((at.getTime() + d) / 1000);
	return {
		sql: `SELECT toString(Timestamp) AS at, ServiceName AS service, SeverityText AS severity, substring(Body, 1, ${REQUEST_LOG_BODY}) AS body, SpanId AS span_id
			FROM ${OTEL_LOGS_TABLE_NAME} WHERE Timestamp >= toDateTime64({start:UInt64}, 9) AND Timestamp <= toDateTime64({end:UInt64}, 9) AND TraceId = {traceId:String}
			ORDER BY Timestamp ASC LIMIT ${REQUEST_LOG_LIMIT + 1}`,
		params: { traceId, start: s(-TRACE_AROUND_MS), end: s(TRACE_AROUND_MS) },
	};
}

async function readRequestLogs(databaseConfigId: string, traceId: string, at: Date): Promise<NonNullable<SecurityEventReplay["logs"]>> {
	const { sql, params } = requestLogsQuery(traceId, at);
	const { data, err } = await dataCollector({ query: sql, query_params: params, clickhouse_settings: SETTINGS }, "query", databaseConfigId);
	if (err) throw new Error(typeof err === "string" ? err : "Logs could not be read.");
	const rows = (Array.isArray(data) ? data : []) as Row[];
	const lines = rows.slice(0, REQUEST_LOG_LIMIT).map((r) => ({
		at: isoOfClickHouse(r.at) ?? String(r.at ?? ""),
		service: String(r.service ?? ""),
		severity: String(r.severity ?? ""),
		body: String(r.body ?? ""),
		spanId: String(r.span_id ?? ""),
	}));
	return { state: lines.length ? "ok" : "none", lines, truncated: rows.length > REQUEST_LOG_LIMIT };
}

/** The event and how it happened, or null when there is no such event in the environment. */
export async function readSecurityEventReplay(databaseConfigId: string, q: SecurityEventQuery, access: ReplayAccess, now = new Date()): Promise<SecurityEventReplay | null> {
	const event = await readSecurityEvent(databaseConfigId, q, access.storesContent, now);
	if (!event) return null;
	// SHIELD: security event page — Edge events need Data protection (as the Edge events list); full addresses only for those who may see them.
	if (event.waf && !access.edge) return null;
	if (event.waf && !access.clientIps) {
		const mask = (r: WafEventRow): WafEventRow => ({ ...r, clientIp: "" });
		event.waf = { row: mask(event.waf.row), matches: event.waf.matches.map(mask) };
	}
	const at = new Date(event.occurredAt);
	const hidden: SecurityEventReplay["hidden"] = [];
	if (!access.edge) hidden.push("edge");
	if (!access.spans) hidden.push("spans");
	let partial = false;
	const attempt = async <T>(what: string, run: () => Promise<T>, fallback: T): Promise<T> => {
		try {
			return await run();
		} catch (err) {
			partial = true;
			consoleLog(`Security event replay read failed (${what}): ${err instanceof Error ? err.name : "error"}`);
			return fallback;
		}
	};

	const hints = { method: event.rasp?.method || undefined, route: event.rasp?.route || undefined };
	let picked: SpanRow | null = null;
	let exact = false;
	// SHIELD: security event trace ids — the event names its trace: read that, not a guess.
	let traced: SpanRow[] = [];
	if (event.traceId && (access.edge || access.spans)) {
		// Steps the caller may not see are left out below (assembleRequestSteps), as for a matched trace.
		traced = await attempt("trace", () => readSpans(databaseConfigId, (table) => buildTraceSpansQuery(table, event.traceId, at)), [] as SpanRow[]);
		// The Edge request span when there is one, else the trace's earliest span.
		picked = traced.find((s) => s.edge) ?? traced[0] ?? null;
		exact = Boolean(picked);
	}
	if (!picked && access.edge && event.app) {
		picked = pickRequest(await attempt("edge", () => readSpans(databaseConfigId, (table) => buildEdgeCandidatesQuery(table, event.app, at)), []), at, hints);
	}
	if (!picked && access.spans && event.app) {
		picked = pickRequest(await attempt("app", () => readSpans(databaseConfigId, (table) => buildAppCandidatesQuery(table, event.app, at)), []), at, hints);
	}
	const spans = exact ? traced : picked ? await attempt("trace", () => readSpans(databaseConfigId, (table) => buildTraceSpansQuery(table, picked!.traceId, at)), [picked]) : [];
	const steps = assembleRequestSteps(event, spans, { edge: access.edge, spans: access.spans });

	let session: SecurityEventReplay["session"] = null;
	if (!access.edge) session = { reason: "hidden" };
	else {
		const edgeSpan = spans.find((s) => s.edge) || (picked?.edge ? picked : null);
		const client = edgeSpan ? sessionClient(edgeSpan, access.clientIps) : null;
		if (!client) session = { reason: "no_client" };
		else {
			const rows = await attempt("session", () => readSpans(databaseConfigId, (table) => buildSessionQuery(table, client, at)), null as SpanRow[] | null);
			if (rows) {
				const { requests, truncated } = toSessionRequests(rows, picked?.traceId ?? "");
				const span = (offset: number) => new Date(at.getTime() + offset).toISOString();
				session = { client: client.value, by: client.by, kind: edgeSpan!.clientKind, start: span(-SESSION_AROUND_MS), end: span(SESSION_AROUND_MS), requests, truncated };
			}
		}
	}

	// SHIELD: content capture — Edge's requests in this replay, by their request ids.
	let captures: SecurityEventReplay["captures"] = {};
	if (access.edge && access.capturesContent) {
		const ids = steps.filter((s) => s.kind === "edge_request" && s.requestId).map((s) => s.requestId as string);
		if (ids.length) captures = await attempt("captures", () => readCapturedRequests(databaseConfigId, ids, at), {});
	}

	// SHIELD: security event page — the request's own log lines (same trace).
	const requestTrace = picked?.traceId || event.traceId;
	let logs: SecurityEventReplay["logs"] = { state: "none", lines: [], truncated: false };
	if (!access.logs) logs = { state: "hidden", lines: [], truncated: false };
	else if (requestTrace) logs = await attempt("logs", () => readRequestLogs(databaseConfigId, requestTrace, at), logs);

	// SHIELD: attack evidence — what the same client tried around this event (else, what this request tried), in order.
	const attempts = await readAttempts(databaseConfigId, event, session, access, at, attempt);

	return {
		event,
		logs,
		attempts,
		request: { link: exact ? "exact" : picked ? "best_effort" : "none", traceId: picked?.traceId ?? "", steps },
		session,
		hidden,
		clientIps: access.clientIps,
		storesContent: access.storesContent,
		capturesContent: access.capturesContent === true,
		captures,
		partial,
	};
}

type Attempt = <T>(what: string, run: () => Promise<T>, fallback: T) => Promise<T>;

/**
 * SHIELD: attack evidence — the client's attempts: its runtime protection
 * events (those in the requests of its session, by trace id) and its
 * requests Edge matched a rule on, oldest first. Without a known client, the
 * runtime protection events of this event's own request. Needs what the
 * session needs (Data protection); content only where it is stored.
 */
async function readAttempts(
	databaseConfigId: string,
	event: SecurityEventDetail,
	session: SecurityEventReplay["session"],
	access: ReplayAccess,
	at: Date,
	attempt: Attempt
): Promise<AttackAttempts> {
	if (!access.edge) return { reason: "hidden" };
	const known = session && "requests" in session ? session : null;
	const traces = new Set<string>();
	if (known) for (const r of known.requests) if (r.traceId) traces.add(r.traceId);
	if (event.traceId) traces.add(event.traceId);
	if (!traces.size) return { reason: "no_client" };
	const window = known ? { start: new Date(known.start), end: new Date(known.end) } : { start: new Date(at.getTime() - TRACE_AROUND_MS), end: new Date(at.getTime() + TRACE_AROUND_MS) };
	const { sql, params } = attemptsQuery(databaseConfigId, Array.from(traces), window, { withPayload: access.storesContent });
	const rows = (await attempt("attempts", () => readCollectorRows(sql, databaseConfigId, params), [] as Row[])) ?? [];
	const items: AttackAttempt[] = rows.slice(0, ATTEMPT_LIMIT).map((r) => ({
		source: "rasp",
		id: String(r.event_id ?? ""),
		at: isoOfClickHouse(r.occurred),
		app: String(r.app ?? ""),
		attack: String(r.attack ?? ""),
		rule: String(r.rule ?? ""),
		decision: String(r.decision ?? ""),
		sink: String(r.sink ?? ""),
		inputKey: String(r.input_key ?? ""),
		method: String(r.method ?? ""),
		route: String(r.route ?? ""),
		payload: evidenceOut(r.payload, ATTEMPT_PAYLOAD_PREVIEW, access.storesContent),
		current: event.source === "rasp" && r.event_id === event.eventId,
	}));
	let truncated = rows.length > ATTEMPT_LIMIT;
	if (known) {
		for (const r of known.requests) {
			if (!r.rules.length || !r.traceId) continue;
			items.push({
				source: "waf",
				id: r.traceId,
				at: r.at,
				app: "",
				attack: "",
				rule: r.rules.join(", "),
				decision: r.decisions.includes("blocked") ? "blocked" : r.decisions[0] || "",
				sink: "",
				inputKey: "",
				method: r.method,
				route: r.path || r.route,
				payload: null,
				current: event.source === "waf" && r.traceId === event.eventId,
			});
		}
		truncated = truncated || known.truncated;
	}
	items.sort((a, b) => a.at.localeCompare(b.at));
	if (items.length > ATTEMPT_LIMIT) truncated = true;
	return { by: known ? "client" : "request", items: items.slice(0, ATTEMPT_LIMIT), truncated };
}
