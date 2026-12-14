// SHIELD: security event replay — one runtime protection (RASP) or AI app
// security event, and "How it happened": each layer the request went through
// in order (Shield360 Edge's decision, the app's spans, the runtime check and
// the outcome), and every request from the same client around it.
//
// Pure and client-safe: identifiers, query text with bound parameters, row
// parsing and the assembly of the timeline. Every value a caller supplies is
// a bound parameter; every scan is bounded in time and rows.
//
// SHIELD: security event trace ids — an event reported by an SDK that knows
// its request's trace (TypeScript 1.2.5+, Edge) carries the W3C trace id, and
// the replay opens that trace (`link: "exact"`). Older events, and SDKs that
// do not send one yet, are matched by app, time, method and route: the
// nearest request that was in flight when the event happened. The answer says
// so (`link: "best_effort"`), and the page labels it.

// SHIELD: security event page — "waf" is one request's Shield360 Edge events, addressed by the request's trace id.
import type { WafEventRow } from "@/lib/security/runtime-events/shared";

export const SECURITY_EVENT_SOURCES = ["rasp", "ai_security", "waf"] as const;
export type SecurityEventSource = (typeof SECURITY_EVENT_SOURCES)[number];
export const isSecurityEventSource = (v: unknown): v is SecurityEventSource => typeof v === "string" && (SECURITY_EVENT_SOURCES as readonly string[]).includes(v);

/** The SDKs mint a 32-character hex id (a UUID without dashes); an Edge event is addressed by its W3C trace id, the same shape. */
export const SECURITY_EVENT_ID = /^[a-f0-9]{32}$/;
export const isSecurityEventId = (v: unknown): v is string => typeof v === "string" && SECURITY_EVENT_ID.test(v);

/** An app name as the URL may carry it: printable, no quotes or backslashes. */
const APP = /^[^\u0000-\u001f'"\\]{1,200}$/;

export const SECURITY_EVENT_PATH = "/detections/event";

/** How far either side of `at` the event itself is looked for. */
export const EVENT_LOOKUP_MS = 10 * 60_000;
/** Without `at`, how far back the event is looked for. */
export const EVENT_LOOKBACK_MS = 7 * 86_400_000;
/** The request: in flight up to this long before the event, or starting just after it (clock skew). */
export const REQUEST_BEFORE_MS = 60_000;
export const REQUEST_AFTER_MS = 5_000;
/** A trace's spans are read this far either side of the event. */
export const TRACE_AROUND_MS = 5 * 60_000;
/** The client's session: this far either side of the event. */
export const SESSION_AROUND_MS = 30 * 60_000;

export const REPLAY_LIMITS = { candidates: 25, spans: 150, session: 200 } as const;

export type SecurityEventQuery = { source: SecurityEventSource; id: string; app?: string; at?: Date };

/** The event's address from the route's id and query; null when malformed. */
export function parseSecurityEventQuery(id: unknown, params: URLSearchParams): SecurityEventQuery | null {
	const source = params.get("source") ?? "rasp";
	if (!isSecurityEventSource(source) || !isSecurityEventId(id)) return null;
	const out: SecurityEventQuery = { source, id };
	const app = params.get("app");
	if (app !== null && app !== "") {
		if (!APP.test(app.trim())) return null;
		out.app = app.trim();
	}
	const at = params.get("at");
	if (at !== null && at !== "") {
		const date = new Date(at);
		if (Number.isNaN(date.getTime())) return null;
		out.at = date;
	}
	return out;
}

/** Where an event opens: its page, with the app and time that keep its lookup cheap. */
export function securityEventHref(source: SecurityEventSource, eventId: string, hints: { app?: string; at?: string } = {}): string {
	const params = new URLSearchParams({ source });
	if (hints.app) params.set("app", hints.app);
	if (hints.at) params.set("at", hints.at);
	return `${SECURITY_EVENT_PATH}/${encodeURIComponent(eventId)}?${params.toString()}`;
}

/** The window the event is looked for in. */
export function eventLookupWindow(q: Pick<SecurityEventQuery, "at">, now = new Date()): { start: Date; end: Date } {
	if (q.at) return { start: new Date(q.at.getTime() - EVENT_LOOKUP_MS), end: new Date(q.at.getTime() + EVENT_LOOKUP_MS) };
	return { start: new Date(now.getTime() - EVENT_LOOKBACK_MS), end: now };
}

/** AI security check names as reported, to the keys of their labels and hints in the messages. */
export const AI_CHECK_MESSAGE_KEYS: Record<string, string> = {
	indirect_injection: "indirectInjection",
	jailbreak: "jailbreak",
	output: "output",
	tool_permission: "toolPermissions",
	limits: "limits",
	mcp: "mcp",
	rag: "rag",
};

/** The AI security actions that stopped or changed something (as lib/platform/ai-security/events.ts AI_SECURITY_ENFORCED_ACTIONS, which is server-only). */
export const AI_ENFORCED_ACTIONS = ["blocked", "denied", "stripped", "redacted", "dropped"] as const;

// ------------------------------------------------------------------ shapes

export type RaspEventDetail = {
	attack: string;
	rule: string;
	decision: string;
	mode: string;
	sink: string;
	source: string;
	inputKey: string;
	route: string;
	method: string;
	framework: string;
	cve: string;
	configVersion: string;
	language: string;
	target: string;
	/** SHIELD: behavior profiles — a novel_behavior event's masked shape and the profile version it was judged against ("" otherwise). */
	shape?: string;
	profileVersion?: string;
	count: number;
	/** Masked; null when content is not stored (Settings → Data retention) or it expired. */
	snippet: string | null;
	/**
	 * SHIELD: attack evidence — the attacker's input and the operation it
	 * reached (the SQL statement, command, path, URL or code), credentials as
	 * their kind and fingerprint, personal data masked, bounded; null when
	 * content is not stored, the app does not send snippets, the SDK does not
	 * send them yet, or they expired.
	 */
	payload?: string | null;
	operation?: string | null;
	/** SHIELD: attack evidence — the app's own code that made the call (`path:line`); "" when not reported. */
	location?: string;
};

/** SHIELD: attack evidence — one attempt by the same client (or in the same request), oldest first. */
export type AttackAttempt = {
	source: "rasp" | "waf";
	/** The event's id: a RASP event id, or the request's trace id for Edge. */
	id: string;
	at: string;
	app: string;
	/** RASP: the attack type. Edge: "" (the rules say what matched). */
	attack: string;
	/** RASP: the rule. Edge: the rules that matched, comma separated. */
	rule: string;
	decision: string;
	sink: string;
	inputKey: string;
	method: string;
	route: string;
	/** The start of what was tried, masked; null when not kept. */
	payload: string | null;
	/** This event. */
	current: boolean;
};

export type AttackAttempts =
	| { by: "client" | "request"; items: AttackAttempt[]; truncated: boolean }
	/** hidden: the caller may not read Edge or runtime protection events; no_client: neither the client nor the request is known. */
	| { reason: "hidden" | "no_client" };

/** SHIELD: attack evidence — the most attempts listed, and how much of each one's input. */
export const ATTEMPT_LIMIT = 100;
export const ATTEMPT_PAYLOAD_PREVIEW = 300;

export type AiSecurityEventDetail = {
	check: string;
	kind: string;
	mode: string;
	action: string;
	source: string;
	tool: string;
	server: string;
	rules: string;
	detail: string;
	count: number;
};

export type SecurityEventDetail = {
	source: SecurityEventSource;
	eventId: string;
	app: string;
	occurredAt: string;
	/** SHIELD: the request's W3C trace id, as the SDK reported it; "" when it did not. */
	traceId: string;
	rasp: RaspEventDetail | null;
	ai: AiSecurityEventDetail | null;
	/** SHIELD: security event page — an Edge event: the one shown (a block first) and every Edge event of the same request. */
	waf?: { row: WafEventRow; matches: WafEventRow[] } | null;
};

/** SHIELD: security event page — one log line the request wrote (same trace), as the Logs list shows it. */
export type RequestLogLine = { at: string; service: string; severity: string; body: string; spanId: string };

export const REPLAY_LAYERS = ["client", "edge", "app", "runtime", "outcome"] as const;
export type ReplayLayer = (typeof REPLAY_LAYERS)[number];

/**
 * One step of the replay. `kind` says what it is; the page words it.
 *   edge_request   the request reached Shield360 Edge
 *   edge_event     an Edge rule matched (waf.blocked, deception.hit, ...)
 *   edge_response  Edge answered or forwarded, with the status
 *   span           one of the app's spans
 *   check          the runtime check (this event)
 *   outcome        what happened to the request
 */
export type ReplayStep = {
	id: string;
	at: string;
	layer: ReplayLayer;
	kind: "edge_request" | "edge_event" | "edge_response" | "span" | "check" | "outcome";
	name: string;
	service?: string;
	method?: string;
	route?: string;
	path?: string;
	status?: number;
	durationMs?: number;
	decision?: string;
	rule?: string;
	error?: boolean;
	traceId?: string;
	spanId?: string;
	/** The step that is this event. */
	current?: boolean;
	/** SHIELD: content capture — Edge's request id, which captured contents are keyed by (edge_request and edge_response). */
	requestId?: string;
};

/** SHIELD: content capture — one side of a captured request, as kept (credentials as tokens, personal data masked). */
export type CapturedSideView = {
	headers: [string, string][];
	body: string;
	contentType: string;
	size: number;
	truncated: boolean;
	/** "" | "binary" | "encoded" | "unread": why the body is not shown. */
	omitted: string;
};

/** SHIELD: content capture — a credential token in captured contents and its credential store reference. */
export type CapturedCredentialRef = { token: string; ref: string; kind: string };

/** SHIELD: content capture — what Edge captured of one request and its response. */
export type CapturedContents = {
	requestId: string;
	method: string;
	path: string;
	status: number;
	request: CapturedSideView;
	response: CapturedSideView;
	credentials: CapturedCredentialRef[];
};

export type SessionRequest = {
	at: string;
	traceId: string;
	method: string;
	route: string;
	path: string;
	host: string;
	status: number;
	durationMs: number;
	/** Edge answered it itself (blocked, decoy, rate limited) rather than forwarding it. */
	answered: boolean;
	rules: string[];
	decisions: string[];
	/** This event's request. */
	current: boolean;
};

export type ReplayLink = "exact" | "best_effort" | "none";

export type SecurityEventReplay = {
	event: SecurityEventDetail;
	request: {
		/** How the request was found: RASP and AI security events carry no trace id. */
		link: ReplayLink;
		traceId: string;
		steps: ReplayStep[];
	};
	session:
		| {
				/** The client: its full address for those who may block it, else its network. */
				client: string;
				by: "address" | "network";
				kind: string;
				start: string;
				end: string;
				requests: SessionRequest[];
				truncated: boolean;
		  }
		| { reason: "no_client" | "hidden" }
		| null;
	/** Parts the caller's role leaves out: Edge events need Data protection, app spans need Traces. */
	hidden: ("edge" | "spans")[];
	/** Whether full client addresses are shown (and so the client may be blocked). */
	clientIps: boolean;
	/** Whether this environment stores content (Settings → Data retention). */
	storesContent: boolean;
	/** SHIELD: content capture — whether this environment captures request and response contents (Settings → Data retention). */
	capturesContent?: boolean;
	/** SHIELD: content capture — captured contents by Edge request id; only those of this request's steps. */
	captures?: Record<string, CapturedContents>;
	/** Some of the replay could not be read; the event itself was. */
	partial: boolean;
	/** SHIELD: security event page — the log lines of this request's trace (they need Logs), oldest first. */
	logs?: { state: "ok" | "hidden" | "none"; lines: RequestLogLine[]; truncated: boolean };
	/** SHIELD: attack evidence — what the same client tried around this event, in order. */
	attempts?: AttackAttempts;
};

// ------------------------------------------------------------------ queries

type Built = { sql: string; params: Record<string, unknown> };
const seconds = (w: { start: Date; end: Date }) => ({ start: Math.floor(w.start.getTime() / 1000), end: Math.ceil(w.end.getTime() / 1000) });
const TIME = "Timestamp >= toDateTime64({start:UInt64}, 9) AND Timestamp <= toDateTime64({end:UInt64}, 9)";

const EDGE_EVENT = "shield360.edge.event";
const edgeArrays = [
	`arrayFilter((a, n) -> n = '${EDGE_EVENT}', Events.Attributes, Events.Name) AS edge_attrs`,
	`arrayMap(t -> toString(t), arrayFilter((t, n) -> n = '${EDGE_EVENT}', Events.Timestamp, Events.Name)) AS edge_times`,
	"arrayMap(a -> a['shield360.edge.rule'], edge_attrs) AS edge_rules",
	"arrayMap(a -> a['shield360.edge.decision'], edge_attrs) AS edge_decisions",
].join(", ");

const SPAN_COLUMNS = [
	"toString(Timestamp) AS time",
	"TraceId AS trace_id",
	"SpanId AS span_id",
	"ParentSpanId AS parent_id",
	"SpanName AS name",
	"ServiceName AS service",
	"Duration AS duration",
	"StatusCode AS status_code",
	"SpanAttributes['http.request.method'] AS method",
	"if(SpanAttributes['http.route'] != '', SpanAttributes['http.route'], SpanAttributes['shield360.edge.route']) AS route",
	"SpanAttributes['http.response.status_code'] AS status",
	"SpanAttributes['shield360.edge.request_id'] AS request_id",
	"SpanAttributes['shield360.edge.path'] AS path",
	"SpanAttributes['server.address'] AS host",
	"SpanAttributes['shield360.edge.client.network'] AS client_network",
	"SpanAttributes['shield360.edge.client.ip'] AS client_ip",
	"SpanAttributes['shield360.edge.client.kind'] AS client_kind",
	"SpanAttributes['shield360.edge.answered'] AS answered",
	edgeArrays,
].join(", ");

/** Shield360 Edge's request spans for the app, around the event: the candidates for its request. */
export function buildEdgeCandidatesQuery(table: string, app: string, at: Date): Built {
	const w = { start: new Date(at.getTime() - REQUEST_BEFORE_MS), end: new Date(at.getTime() + REQUEST_AFTER_MS) };
	return {
		sql: `SELECT ${SPAN_COLUMNS} FROM ${table} WHERE ${TIME} AND SpanAttributes['shield360.edge.request_id'] != '' AND SpanAttributes['shield360.rasp.app'] = {app:String} ORDER BY Timestamp DESC LIMIT ${REPLAY_LIMITS.candidates}`,
		params: { ...seconds(w), app },
	};
}

/** The app's own server spans around the event, for when Edge did not see the request. */
export function buildAppCandidatesQuery(table: string, app: string, at: Date): Built {
	const w = { start: new Date(at.getTime() - REQUEST_BEFORE_MS), end: new Date(at.getTime() + REQUEST_AFTER_MS) };
	return {
		sql: `SELECT ${SPAN_COLUMNS} FROM ${table} WHERE ${TIME} AND ServiceName = {app:String} AND (ParentSpanId = '' OR SpanKind IN ('SPAN_KIND_SERVER', 'Server')) ORDER BY Timestamp DESC LIMIT ${REPLAY_LIMITS.candidates}`,
		params: { ...seconds(w), app },
	};
}

/** Every span of one trace, read only near the event. */
export function buildTraceSpansQuery(table: string, traceId: string, at: Date): Built {
	const w = { start: new Date(at.getTime() - TRACE_AROUND_MS), end: new Date(at.getTime() + TRACE_AROUND_MS) };
	return {
		sql: `SELECT ${SPAN_COLUMNS} FROM ${table} WHERE ${TIME} AND TraceId = {trace:String} ORDER BY Timestamp LIMIT ${REPLAY_LIMITS.spans}`,
		params: { ...seconds(w), trace: traceId },
	};
}

/** Every request from one client (an address, or a network) that passed Edge around the event; one more than shown, to say when there were more. */
export function buildSessionQuery(table: string, client: { value: string; by: "address" | "network" }, at: Date): Built {
	const w = { start: new Date(at.getTime() - SESSION_AROUND_MS), end: new Date(at.getTime() + SESSION_AROUND_MS) };
	const column = client.by === "address" ? "SpanAttributes['shield360.edge.client.ip']" : "SpanAttributes['shield360.edge.client.network']";
	return {
		sql: `SELECT ${SPAN_COLUMNS} FROM ${table} WHERE ${TIME} AND SpanAttributes['shield360.edge.request_id'] != '' AND ${column} = {client:String} ORDER BY Timestamp LIMIT ${REPLAY_LIMITS.session + 1}`,
		params: { ...seconds(w), client: client.value },
	};
}

// ------------------------------------------------------------------ rows

type Row = Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));
const num = (v: unknown) => {
	const n = Number(v);
	return Number.isFinite(n) ? n : 0;
};
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.map(str) : []);

/** A ClickHouse time we stored ("2026-11-07 12:00:00.123456789", UTC) as ISO 8601; "" when it is not one. */
export function isoOfClickHouse(value: unknown): string {
	const text = str(value);
	if (!text || text.startsWith("1970")) return "";
	if (text.includes("T")) {
		const d = new Date(text);
		return Number.isNaN(d.getTime()) ? "" : d.toISOString();
	}
	const date = new Date(`${text.replace(" ", "T").replace(/(\.\d{3})\d*$/, "$1")}Z`);
	return Number.isNaN(date.getTime()) ? "" : date.toISOString();
}

export type SpanRow = {
	at: string;
	traceId: string;
	spanId: string;
	parentId: string;
	name: string;
	service: string;
	durationMs: number;
	error: boolean;
	method: string;
	route: string;
	status: number;
	edge: boolean;
	path: string;
	host: string;
	clientNetwork: string;
	clientIp: string;
	clientKind: string;
	answered: boolean;
	edgeEvents: { at: string; rule: string; decision: string }[];
	/** SHIELD: content capture — Edge's request id. */
	requestId?: string;
};

export function toSpanRow(r: Row): SpanRow {
	const times = strings(r.edge_times);
	const rules = strings(r.edge_rules);
	const decisions = strings(r.edge_decisions);
	const status = str(r.status_code);
	return {
		at: isoOfClickHouse(r.time),
		traceId: str(r.trace_id),
		spanId: str(r.span_id),
		parentId: str(r.parent_id),
		name: str(r.name),
		service: str(r.service),
		durationMs: Math.round(num(r.duration) / 1e4) / 100,
		error: status === "STATUS_CODE_ERROR" || status === "Error",
		method: str(r.method),
		route: str(r.route),
		status: num(r.status),
		edge: str(r.request_id) !== "",
		path: str(r.path),
		host: str(r.host),
		clientNetwork: str(r.client_network),
		clientIp: str(r.client_ip),
		clientKind: str(r.client_kind),
		answered: str(r.answered) === "true",
		edgeEvents: rules.map((rule, i) => ({ at: isoOfClickHouse(times[i]) || isoOfClickHouse(r.time), rule, decision: decisions[i] || "" })),
		requestId: str(r.request_id),
	};
}

/** The first path segment, as Edge reports it (`/api`). */
export const firstSegment = (route: string): string => {
	const match = /^\/[^/?#]*/.exec(route);
	return match ? match[0] : "";
};

/**
 * The request the event most likely happened in: a span in flight at the
 * event beats one that is not; then one with the event's method and route
 * (or, for Edge, its first path segment); then the nearest start.
 */
export function pickRequest(candidates: SpanRow[], at: Date, hints: { method?: string; route?: string } = {}): SpanRow | null {
	const t = at.getTime();
	const segment = hints.route ? firstSegment(hints.route) : "";
	let best: { row: SpanRow; score: number; distance: number } | null = null;
	for (const row of candidates) {
		const start = Date.parse(row.at);
		if (!row.traceId || Number.isNaN(start)) continue;
		const end = start + row.durationMs;
		const inFlight = start <= t + REQUEST_AFTER_MS && t <= end + 1000;
		let score = inFlight ? 4 : 0;
		if (hints.method && row.method && row.method.toUpperCase() === hints.method.toUpperCase()) score += 1;
		if (hints.route && row.route === hints.route) score += 2;
		else if (segment && row.path && row.path === segment) score += 1;
		const distance = Math.abs(t - start);
		if (!best || score > best.score || (score === best.score && distance < best.distance)) best = { row, score, distance };
	}
	return best?.row ?? null;
}

const LAYER_ORDER: Record<ReplayLayer, number> = { client: 0, edge: 1, app: 2, runtime: 3, outcome: 4 };
const KIND_ORDER: Record<ReplayStep["kind"], number> = { edge_request: 0, edge_event: 1, span: 2, check: 3, outcome: 4, edge_response: 5 };

/** Steps in the order they happened; at the same moment, outer layers first. */
export function orderSteps(steps: ReplayStep[]): ReplayStep[] {
	return steps
		.map((step, index) => ({ step, index }))
		.sort((a, b) => {
			const ta = Date.parse(a.step.at);
			const tb = Date.parse(b.step.at);
			if (ta !== tb) return (Number.isNaN(ta) ? Infinity : ta) - (Number.isNaN(tb) ? Infinity : tb);
			return LAYER_ORDER[a.step.layer] - LAYER_ORDER[b.step.layer] || KIND_ORDER[a.step.kind] - KIND_ORDER[b.step.kind] || a.index - b.index;
		})
		.map(({ step }) => step);
}

const plus = (iso: string, ms: number) => {
	const t = Date.parse(iso);
	return Number.isNaN(t) ? iso : new Date(t + ms).toISOString();
};

/** The decision the event's source reached, in one word: blocked, monitored, or the AI action. */
export function decisionOf(event: SecurityEventDetail): string {
	return event.rasp?.decision || event.ai?.action || event.waf?.row.decision || "";
}

/**
 * This request's steps: Edge's request, its rule matches and its answer, the
 * app's spans of the same trace, the runtime check (this event) and the
 * outcome. Spans are those of the trace the request was matched to.
 */
export function assembleRequestSteps(event: SecurityEventDetail, spans: SpanRow[], options: { edge: boolean; spans: boolean }): ReplayStep[] {
	const steps: ReplayStep[] = [];
	for (const span of spans) {
		if (span.edge) {
			if (!options.edge) continue;
			const requestId = span.requestId || undefined;
			steps.push({ id: `edge-in-${span.spanId}`, at: span.at, layer: "edge", kind: "edge_request", name: span.name, method: span.method, route: span.route, path: span.path, traceId: span.traceId, spanId: span.spanId, requestId });
			span.edgeEvents.forEach((e, i) =>
				steps.push({ id: `edge-ev-${span.spanId}-${i}`, at: e.at, layer: "edge", kind: "edge_event", name: e.rule, rule: e.rule, decision: e.decision, traceId: span.traceId })
			);
			steps.push({
				id: `edge-out-${span.spanId}`,
				at: plus(span.at, span.durationMs),
				layer: "edge",
				kind: "edge_response",
				name: span.name,
				status: span.status,
				decision: span.answered ? "answered" : "forwarded",
				durationMs: span.durationMs,
				traceId: span.traceId,
				requestId,
			});
		} else if (options.spans) {
			steps.push({
				id: `span-${span.spanId}`,
				at: span.at,
				layer: "app",
				kind: "span",
				name: span.name,
				service: span.service,
				method: span.method,
				route: span.route,
				status: span.status || undefined,
				durationMs: span.durationMs,
				error: span.error,
				traceId: span.traceId,
				spanId: span.spanId,
			});
		}
	}
	const rasp = event.rasp;
	// SHIELD: security event page — an Edge event is Edge's own rule match: that step is this event, and there is no runtime check.
	if (event.waf) {
		const own = steps.find((st) => st.kind === "edge_event");
		if (own) own.current = true;
		steps.push({ id: `outcome-${event.eventId}`, at: plus(event.occurredAt, 1), layer: "outcome", kind: "outcome", name: decisionOf(event), decision: decisionOf(event) });
		return orderSteps(steps);
	}
	steps.push({
		id: `check-${event.eventId}`,
		at: event.occurredAt,
		layer: "runtime",
		kind: "check",
		name: rasp ? rasp.attack : event.ai?.check || "",
		rule: rasp ? rasp.rule : event.ai?.kind,
		route: rasp?.route || undefined,
		method: rasp?.method || undefined,
		current: true,
	});
	steps.push({ id: `outcome-${event.eventId}`, at: plus(event.occurredAt, 1), layer: "outcome", kind: "outcome", name: decisionOf(event), decision: decisionOf(event) });
	return orderSteps(steps);
}

/** The client's requests, oldest first, without the one past the limit. */
export function toSessionRequests(rows: SpanRow[], currentTrace: string): { requests: SessionRequest[]; truncated: boolean } {
	const truncated = rows.length > REPLAY_LIMITS.session;
	const requests = rows.slice(0, REPLAY_LIMITS.session).map((r) => ({
		at: r.at,
		traceId: r.traceId,
		method: r.method,
		route: r.route,
		path: r.path,
		host: r.host,
		status: r.status,
		durationMs: r.durationMs,
		answered: r.answered,
		rules: r.edgeEvents.map((e) => e.rule).filter(Boolean),
		decisions: r.edgeEvents.map((e) => e.decision).filter(Boolean),
		current: !!currentTrace && r.traceId === currentTrace,
	}));
	return { requests: requests.sort((a, b) => a.at.localeCompare(b.at)), truncated };
}

/** The client a session is read for: the full address only for those who may block it, else the network. */
export function sessionClient(span: Pick<SpanRow, "clientIp" | "clientNetwork">, clientIps: boolean): { value: string; by: "address" | "network" } | null {
	if (clientIps && span.clientIp) return { value: span.clientIp, by: "address" };
	if (span.clientNetwork) return { value: span.clientNetwork, by: "network" };
	return null;
}

export function toRaspDetail(r: Row, snippet: string | null, evidence: { payload: string | null; operation: string | null } = { payload: null, operation: null }): RaspEventDetail {
	return {
		attack: str(r.attack),
		rule: str(r.rule),
		decision: str(r.decision),
		mode: str(r.mode),
		sink: str(r.sink),
		source: str(r.source),
		inputKey: str(r.input_key),
		route: str(r.route),
		method: str(r.method),
		framework: str(r.framework),
		cve: str(r.cve),
		configVersion: str(r.config_version),
		language: str(r.language),
		target: str(r.target),
		shape: str(r.behavior_shape),
		profileVersion: str(r.profile_version),
		count: Math.max(1, num(r.count)),
		snippet,
		// SHIELD: attack evidence.
		payload: evidence.payload,
		operation: evidence.operation,
		location: str(r.location),
	};
}

export function toAiDetail(r: Row): AiSecurityEventDetail {
	return {
		check: str(r.check_name),
		kind: str(r.kind),
		mode: str(r.mode),
		action: str(r.action),
		source: str(r.source),
		tool: str(r.tool),
		server: str(r.server),
		rules: str(r.rules),
		detail: str(r.detail),
		count: Math.max(1, num(r.count)),
	};
}
