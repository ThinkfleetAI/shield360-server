/**
 * SHIELD: security event replay — the pure parts: the event's address, the
 * request it is matched to (RASP and AI security records carry no trace id,
 * so it is found by app, time, method and route), the order of the steps,
 * the client's session and the words the page shows.
 */
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(), connectorDataCollector: jest.fn(), dataCollector: jest.fn() }));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/platform/traces/clickhouse-read", () => ({ traceReadScope: jest.fn(), queryScopedTracesSql: jest.fn() }));
jest.mock("@/lib/alerts/emit", () => ({ emitAlertEvent: jest.fn() }));

import getMessage from "@/constants/messages";
import { AI_SECURITY_ENFORCED_ACTIONS } from "@/lib/platform/ai-security/events";
import { COLLECTOR_SCHEMA } from "@/lib/platform/collector/schema";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { securityEventQuery } from "@/lib/security/event-replay/read";
import {
	AI_ENFORCED_ACTIONS,
	REPLAY_LIMITS,
	assembleRequestSteps,
	buildSessionQuery,
	buildTraceSpansQuery,
	isoOfClickHouse,
	orderSteps,
	parseSecurityEventQuery,
	pickRequest,
	securityEventHref,
	sessionClient,
	toSessionRequests,
	toSpanRow,
	type SecurityEventDetail,
	type SpanRow,
} from "@/lib/security/event-replay/shared";
import { eventSummary, requestPlayerSteps, sessionPlayerSteps } from "@/lib/security/event-replay/view";
import { clampStep } from "@/components/(playground)/detections/event-replay";

const ID = "0123456789abcdef0123456789abcdef";
const AT = new Date("2026-11-07T10:00:00.500Z");

const span = (over: Partial<SpanRow>): SpanRow => ({
	at: "2026-11-07T10:00:00.400Z",
	traceId: "t1",
	spanId: "s1",
	parentId: "",
	name: "GET shop",
	service: "edge",
	durationMs: 200,
	error: false,
	method: "GET",
	route: "",
	status: 200,
	edge: false,
	path: "",
	host: "",
	clientNetwork: "",
	clientIp: "",
	clientKind: "",
	answered: false,
	edgeEvents: [],
	...over,
});

const event: SecurityEventDetail = {
	source: "rasp",
	eventId: ID,
	traceId: "",
	app: "shop",
	occurredAt: AT.toISOString(),
	rasp: {
		attack: "sql_injection",
		rule: "sqli.userinput",
		decision: "blocked",
		mode: "block",
		sink: "pg.query",
		source: "request",
		inputKey: "query.id",
		route: "/users/:id",
		method: "GET",
		framework: "express",
		cve: "",
		configVersion: "v3",
		language: "node",
		target: "",
		count: 1,
		snippet: null,
	},
	ai: null,
};

describe("the event's address", () => {
	it("accepts a 32-character hex id with a known source, and optional app and time", () => {
		expect(parseSecurityEventQuery(ID, new URLSearchParams("source=rasp&app=shop&at=2026-11-07T10:00:00Z"))).toEqual({ source: "rasp", id: ID, app: "shop", at: new Date("2026-11-07T10:00:00Z") });
		expect(parseSecurityEventQuery(ID, new URLSearchParams(""))).toEqual({ source: "rasp", id: ID });
		expect(parseSecurityEventQuery(ID, new URLSearchParams("source=ai_security"))).toMatchObject({ source: "ai_security" });
	});

	it("refuses anything else", () => {
		for (const [id, qs] of [
			["abc", ""],
			[ID.slice(1), ""],
			[`${ID}0`, ""],
			[ID, "source=edge"],
			[ID, "at=not-a-time"],
			[ID, "app=a'b"],
			[undefined, ""],
		] as const) {
			expect(parseSecurityEventQuery(id, new URLSearchParams(qs))).toBeNull();
		}
	});

	it("links to the event's page with the app and time that bound its lookup", () => {
		expect(securityEventHref("rasp", ID, { app: "my shop", at: "2026-11-07T10:00:00.000Z" })).toBe(`/detections/event/${ID}?source=rasp&app=my+shop&at=2026-11-07T10%3A00%3A00.000Z`);
		expect(securityEventHref("ai_security", ID)).toBe(`/detections/event/${ID}?source=ai_security`);
	});
});

describe("the queries", () => {
	it("bind every caller value and bound the scan in time and rows", () => {
		const trace = buildTraceSpansQuery("db.otel_traces", "t'1", AT);
		expect(trace.sql).not.toContain("t'1");
		expect(trace.params).toMatchObject({ trace: "t'1", start: Math.floor((AT.getTime() - 300_000) / 1000), end: Math.ceil((AT.getTime() + 300_000) / 1000) });
		expect(trace.sql).toContain(`LIMIT ${REPLAY_LIMITS.spans}`);
		const session = buildSessionQuery("db.otel_traces", { value: "203.0.113.0/24", by: "network" }, AT);
		expect(session.sql).toContain(`LIMIT ${REPLAY_LIMITS.session + 1}`);
		expect(Number(session.params.end) - Number(session.params.start)).toBeLessThanOrEqual(3601);
	});

	it("reads only columns the RASP and AI security tables have, without a time-unbounded scan", () => {
		const now = new Date("2026-11-07T12:00:00Z");
		for (const source of ["rasp", "ai_security"] as const) {
			const { sql } = securityEventQuery("cfg_a", { source, id: ID }, { withSnippet: true }, now);
			const table = source === "rasp" ? COLLECTOR_TABLES.raspEvents : COLLECTOR_TABLES.aiSecurityEvents;
			const columns = new Set(COLLECTOR_SCHEMA.find((s) => s.table === table)!.columns.map((c) => c.name));
			const selected = sql.slice(sql.indexOf("SELECT") + 6, sql.indexOf(" FROM ")).split(",").map((c) => c.trim().split(/\s|\(/)[0]);
			for (const column of selected.filter((c) => /^[a-z_]+$/.test(c) && c !== "toString" && c !== "if")) expect(columns).toContain(column);
			// Without a time, the last 7 days.
			expect(sql).toContain("occurred_at >= parseDateTimeBestEffort('2026-10-31 12:00:00')");
		}
	});
});

describe("matching the request (best effort: no trace id on the event)", () => {
	it("prefers a request in flight at the event, then the method and route, then the nearest", () => {
		const finished = span({ traceId: "early", at: "2026-11-07T10:00:00.000Z", durationMs: 50, edge: true, path: "/users" });
		const inFlight = span({ traceId: "hit", at: "2026-11-07T10:00:00.300Z", durationMs: 400, edge: true, path: "/users" });
		const otherRoute = span({ traceId: "other", at: "2026-11-07T10:00:00.450Z", durationMs: 400, edge: true, path: "/admin" });
		expect(pickRequest([finished, otherRoute, inFlight], AT, { method: "GET", route: "/users/:id" })?.traceId).toBe("hit");
		expect(pickRequest([finished], AT)?.traceId).toBe("early");
		expect(pickRequest([], AT)).toBeNull();
	});

	it("matches the app's own route template exactly when Edge did not see the request", () => {
		const a = span({ traceId: "a", route: "/orders", at: "2026-11-07T10:00:00.450Z" });
		const b = span({ traceId: "b", route: "/users/:id", at: "2026-11-07T10:00:00.300Z" });
		expect(pickRequest([a, b], AT, { route: "/users/:id" })?.traceId).toBe("b");
	});
});

describe("this request's steps", () => {
	const edge = span({ spanId: "e1", edge: true, at: "2026-11-07T10:00:00.400Z", durationMs: 200, path: "/users", status: 403, answered: false, edgeEvents: [{ at: "2026-11-07T10:00:00.410Z", rule: "waf.matched", decision: "monitored" }] });
	const app = span({ spanId: "a1", parentId: "e1", service: "shop", name: "GET /users/:id", at: "2026-11-07T10:00:00.450Z", durationMs: 60 });
	const db = span({ spanId: "a2", parentId: "a1", service: "shop", name: "pg.query", at: "2026-11-07T10:00:00.500Z", durationMs: 1 });

	it("puts each layer in the order it happened, joined by the trace", () => {
		const steps = assembleRequestSteps(event, [db, app, edge], { edge: true, spans: true });
		expect(steps.map((s) => s.id)).toEqual(["edge-in-e1", "edge-ev-e1-0", "span-a1", "span-a2", `check-${ID}`, `outcome-${ID}`, "edge-out-e1"]);
		expect(steps.filter((s) => s.traceId).every((s) => s.traceId === "t1")).toBe(true);
		expect(steps.find((s) => s.current)?.kind).toBe("check");
	});

	it("leaves out what the caller may not see", () => {
		expect(assembleRequestSteps(event, [edge, app], { edge: false, spans: true }).some((s) => s.layer === "edge")).toBe(false);
		expect(assembleRequestSteps(event, [edge, app], { edge: true, spans: false }).some((s) => s.layer === "app")).toBe(false);
	});

	it("still shows the runtime check and the outcome when no request was matched", () => {
		expect(assembleRequestSteps(event, [], { edge: true, spans: true }).map((s) => s.kind)).toEqual(["check", "outcome"]);
	});

	it("orders steps at the same moment from the outside in", () => {
		const at = "2026-11-07T10:00:00.000Z";
		const ordered = orderSteps([
			{ id: "o", at, layer: "outcome", kind: "outcome", name: "" },
			{ id: "c", at, layer: "runtime", kind: "check", name: "" },
			{ id: "e", at, layer: "edge", kind: "edge_request", name: "" },
		]);
		expect(ordered.map((s) => s.id)).toEqual(["e", "c", "o"]);
	});

	it("words the steps for the player", () => {
		const m = getMessage();
		const worded = requestPlayerSteps({ event, request: { link: "best_effort", traceId: "t1", steps: assembleRequestSteps(event, [edge, app], { edge: true, spans: true }) } }, m);
		expect(worded[0].title).toBe("The request reached Shield360 Edge: GET /users");
		expect(worded[1].title).toBe("Edge rule matched: WAF match (monitored)");
		expect(worded.find((s) => s.current)?.title).toBe("Runtime check caught sql injection (rule sqli.userinput)");
		expect(worded.find((s) => s.id.startsWith("outcome"))).toMatchObject({ tone: "ok", title: m.SECURITY_EVENT_STEP_OUTCOME.blocked });
		expect(eventSummary(event, m)).toBe("Runtime protection stopped sql injection in shop on GET /users/:id. The call it targeted never ran.");
	});
});

describe("the client's session", () => {
	it("uses the full address only for those who may block it", () => {
		const s = span({ clientIp: "203.0.113.7", clientNetwork: "203.0.113.0/24" });
		expect(sessionClient(s, true)).toEqual({ value: "203.0.113.7", by: "address" });
		expect(sessionClient(s, false)).toEqual({ value: "203.0.113.0/24", by: "network" });
		expect(sessionClient(span({}), true)).toBeNull();
	});

	it("lists requests oldest first, marks this one, and says when there were more", () => {
		const rows = Array.from({ length: REPLAY_LIMITS.session + 1 }, (_, i) =>
			span({ traceId: `t${i}`, at: new Date(AT.getTime() - i * 1000).toISOString(), edgeEvents: i === 3 ? [{ at: "", rule: "deception.hit", decision: "blocked" }] : [] })
		);
		const { requests, truncated } = toSessionRequests(rows, "t3");
		expect(truncated).toBe(true);
		expect(requests).toHaveLength(REPLAY_LIMITS.session);
		expect([...requests].map((r) => r.at)).toEqual(requests.map((r) => r.at).sort());
		expect(requests.filter((r) => r.current).map((r) => r.traceId)).toEqual(["t3"]);
		const worded = sessionPlayerSteps(requests, getMessage());
		const current = worded.find((s) => s.current)!;
		expect(current.label).toBe("This event");
		expect(current.detail).toContain("Decoy path hit");
	});
});

describe("rows", () => {
	it("reads ClickHouse times and Edge's events off a span row", () => {
		expect(isoOfClickHouse("2026-11-07 10:00:00.123456789")).toBe("2026-11-07T10:00:00.123Z");
		expect(isoOfClickHouse("1970-01-01 00:00:00")).toBe("");
		const row = toSpanRow({ time: "2026-11-07 10:00:00.400", trace_id: "t", span_id: "s", duration: 1_500_000, request_id: "r", answered: "true", edge_times: ["2026-11-07 10:00:00.410"], edge_rules: ["deception.hit"], edge_decisions: ["blocked"], status_code: "STATUS_CODE_ERROR" });
		expect(row).toMatchObject({ edge: true, answered: true, durationMs: 1.5, error: true, edgeEvents: [{ at: "2026-11-07T10:00:00.410Z", rule: "deception.hit", decision: "blocked" }] });
	});

	it("keeps the client-safe list of enforced AI actions in step with the server's", () => {
		expect([...AI_ENFORCED_ACTIONS].sort()).toEqual([...AI_SECURITY_ENFORCED_ACTIONS].sort());
	});

	it("keeps the player within its steps", () => {
		expect(clampStep(-1, 3)).toBe(0);
		expect(clampStep(5, 3)).toBe(2);
		expect(clampStep(0, 0)).toBe(0);
	});
});
