/**
 * @jest-environment node
 *
 * SHIELD: security event replay — GET /api/app-security/events/[id]. A RASP
 * event needs Data protection and an AI security event AI security, checked
 * on the server, in the caller's current environment. The id is checked
 * before anything is read; every value is a bound parameter. Edge's steps
 * need Data protection and the app's spans Traces, and full client
 * addresses only reach people who may change the firewall.
 */
jest.mock("@/lib/rbac/permissions", () => ({ ...jest.requireActual("@/lib/rbac/permissions"), currentPrincipal: jest.fn() }));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(), connectorDataCollector: jest.fn(), intelligenceDataCollector: jest.fn(), OTEL_LOGS_TABLE_NAME: "otel_logs" }));
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
jest.mock("@/lib/modules/enforcement", () => ({ refuseMissingModule: jest.fn(async () => null) }));
jest.mock("@/lib/audit/route", () => ({ withAccessLog: (_a: unknown, handler: unknown) => handler }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/lib/platform/retention/store", () => ({ contentPolicyFor: jest.fn() }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { databaseConfig: { findUnique: jest.fn() } } }));
const mockTraces = jest.fn();
jest.mock("@/lib/platform/traces/clickhouse-read", () => ({
	traceReadScope: jest.fn(async (id: string) => ({ table: `db_${id}.otel_traces`, where: "1 = 1" })),
	queryScopedTracesSql: (...a: unknown[]) => mockTraces(...a),
}));

import { GET } from "@/app/api/app-security/events/[id]/route";
import prisma from "@/lib/prisma";
import { intelligenceDataCollector } from "@/lib/platform/common";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { contentPolicyFor } from "@/lib/platform/retention/store";
import { currentPrincipal } from "@/lib/rbac/permissions";

const ID = "0123456789abcdef0123456789abcdef";
const RASP_READ = "compliance.dataprotection.view";
const FIREWALL = ["collector.enroll", "collector.policy"];
const as = (permissions: string[] | null, organisationId = "org_a") =>
	(currentPrincipal as jest.Mock).mockResolvedValue(permissions ? { kind: "user", userId: "u1", organisationId, roleKey: "custom", permissions: new Set(permissions) } : null);
const collector = intelligenceDataCollector as jest.Mock;
const get = (id: string, qs = "?source=rasp&app=shop&at=2026-11-07T10:00:00.500Z") => GET(new Request(`http://localhost/api/app-security/events/${id}${qs}`), { params: Promise.resolve({ id }) });

const RASP_ROW = {
	event_id: ID,
	occurred: "2026-11-07 10:00:00.500",
	app: "shop",
	attack: "deception",
	rule: "deception.path",
	decision: "blocked",
	mode: "block",
	sink: "http.request",
	source: "request",
	input_key: "path",
	route: "/.git/config",
	method: "GET",
	framework: "express",
	language: "node",
	config_version: "v12",
	count: 1,
	snippet: "",
};

const EDGE_SPAN = {
	time: "2026-11-07 10:00:00.400",
	trace_id: "t1",
	span_id: "e1",
	parent_id: "",
	name: "GET shop",
	service: "edge",
	duration: 200_000_000,
	method: "GET",
	route: "shop",
	status: "404",
	request_id: "rq1",
	path: "/.git",
	client_network: "203.0.113.0/24",
	client_ip: "203.0.113.7",
	client_kind: "scanner",
	answered: "false",
	edge_times: ["2026-11-07 10:00:00.410"],
	edge_rules: ["deception.hit"],
	edge_decisions: ["monitored"],
};
const APP_SPAN = { ...EDGE_SPAN, time: "2026-11-07 10:00:00.450", span_id: "a1", parent_id: "e1", name: "GET /.git/config", service: "shop", duration: 60_000_000, request_id: "", path: "", client_ip: "", client_network: "", edge_times: [], edge_rules: [], edge_decisions: [] };
const EARLIER = { ...EDGE_SPAN, time: "2026-11-07 09:59:30.000", trace_id: "t0", span_id: "e0", path: "/.env", answered: "true", edge_rules: ["deception.hit"], edge_decisions: ["blocked"] };

beforeEach(() => {
	jest.clearAllMocks();
	(resolveCollectorTenant as jest.Mock).mockResolvedValue([null, "cfg_a"]);
	(prisma.databaseConfig.findUnique as jest.Mock).mockImplementation(async ({ where }: { where: { id: string } }) =>
		where.id === "cfg_a" ? { projectId: "proj_a", project: { organisationId: "org_a" } } : { projectId: "proj_b", project: { organisationId: "org_b" } }
	);
	(contentPolicyFor as jest.Mock).mockResolvedValue({ settings: { storeContent: false } });
	collector.mockResolvedValue({ data: [RASP_ROW], err: null });
	mockTraces.mockImplementation(async (sql: string) => {
		if (sql.includes("TraceId = {trace:String}")) return { data: [EDGE_SPAN, APP_SPAN], err: null };
		if (sql.includes("{client:String}")) return { data: [EARLIER, EDGE_SPAN], err: null };
		if (sql.includes("SpanAttributes['shield360.rasp.app'] = {app:String}")) return { data: [EDGE_SPAN], err: null };
		return { data: [], err: null };
	});
});

describe("GET /api/app-security/events/[id]", () => {
	it("reads the event in the caller's own environment, with the id and app bound", async () => {
		as([RASP_READ, "traces.read"]);
		const res = await get(ID);
		expect(res.status).toBe(200);
		const [params, kind, tenant] = collector.mock.calls[0];
		expect(tenant).toBe("cfg_a");
		expect(kind).toBe("query");
		expect(params.query).toContain("database_config_id = 'cfg_a'");
		expect(params.query).toContain("event_id = {id:String}");
		expect(params.query).not.toContain(ID);
		expect(params.query_params).toEqual({ id: ID, app: "shop" });
		// Bounded in time around `at`.
		expect(params.query).toMatch(/occurred_at >= parseDateTimeBestEffort\('2026-11-07 09:50:00'\) AND occurred_at <= parseDateTimeBestEffort\('2026-11-07 10:10:00'\)/);
		for (const [sql, , config, options] of mockTraces.mock.calls) {
			expect(sql).toContain("FROM db_cfg_a.otel_traces");
			expect(sql).toMatch(/LIMIT \d+$/);
			expect(config).toBe("cfg_a");
			expect(options.query_params.start).toEqual(expect.any(Number));
		}
		const { data } = await res.json();
		expect(data.event).toMatchObject({ source: "rasp", eventId: ID, app: "shop", rasp: { attack: "deception", inputKey: "path", route: "/.git/config", snippet: null } });
		expect(data.request).toMatchObject({ link: "best_effort", traceId: "t1" });
		expect(data.request.steps.map((s: { kind: string }) => s.kind)).toEqual(["edge_request", "edge_event", "span", "check", "outcome", "edge_response"]);
		expect(data.hidden).toEqual([]);
	});

	it("refuses a role without Data protection, and AI security events without AI security", async () => {
		as(["observability.read"]);
		expect((await get(ID)).status).toBe(403);
		as([RASP_READ]);
		expect((await get(ID, "?source=ai_security")).status).toBe(403);
		expect(collector).not.toHaveBeenCalled();
		expect(mockTraces).not.toHaveBeenCalled();
	});

	it("refuses a caller without a session, and another organization's environment", async () => {
		as(null);
		expect((await get(ID)).status).toBe(401);
		as([RASP_READ], "org_b");
		expect((await get(ID)).status).toBe(403);
		expect(collector).not.toHaveBeenCalled();
	});

	it("answers 400 to a malformed id, source, app or time before reading anything", async () => {
		as([RASP_READ]);
		for (const [id, qs] of [
			["not-an-id", "?source=rasp"],
			[ID.toUpperCase(), "?source=rasp"],
			[`${ID}' OR 1=1`, "?source=rasp"],
			[ID, "?source=sql"],
			[ID, "?source=rasp&at=yesterday"],
			[ID, "?source=rasp&app=sh'op"],
		]) {
			expect((await get(id, qs)).status).toBe(400);
		}
		expect(collector).not.toHaveBeenCalled();
	});

	it("answers 404 when the environment has no such event", async () => {
		as([RASP_READ]);
		collector.mockResolvedValue({ data: [], err: null });
		expect((await get(ID)).status).toBe(404);
	});

	it("shows the client's network, never its address, to readers who may not change the firewall", async () => {
		as([RASP_READ, "traces.read"]);
		let body = await (await get(ID)).json();
		expect(body.data.clientIps).toBe(false);
		expect(body.data.session).toMatchObject({ client: "203.0.113.0/24", by: "network", kind: "scanner" });
		expect(JSON.stringify(body)).not.toContain("203.0.113.7");
		const session = mockTraces.mock.calls.find(([sql]) => sql.includes("{client:String}"))!;
		expect(session[0]).toContain("SpanAttributes['shield360.edge.client.network'] = {client:String}");
		expect(session[3].query_params.client).toBe("203.0.113.0/24");

		mockTraces.mockClear();
		as([RASP_READ, "traces.read", ...FIREWALL]);
		body = await (await get(ID)).json();
		expect(body.data.clientIps).toBe(true);
		expect(body.data.session).toMatchObject({ client: "203.0.113.7", by: "address" });
		expect(mockTraces.mock.calls.find(([sql]) => sql.includes("{client:String}"))![3].query_params.client).toBe("203.0.113.7");
	});

	it("reads the client's session around the event, oldest first, marking this request", async () => {
		as([RASP_READ]);
		const { data } = await (await get(ID)).json();
		expect(data.session.requests.map((r: { path: string; current: boolean; answered: boolean }) => [r.path, r.current, r.answered])).toEqual([
			["/.env", false, true],
			["/.git", true, false],
		]);
	});

	it("leaves the app's spans out for a role without Traces, and says so", async () => {
		as([RASP_READ]);
		const { data } = await (await get(ID)).json();
		expect(data.hidden).toEqual(["spans"]);
		expect(data.request.steps.some((s: { kind: string }) => s.kind === "span")).toBe(false);
		expect(mockTraces.mock.calls.some(([sql]) => sql.includes("ServiceName = {app:String}"))).toBe(false);
	});

	it("reads an AI security event under AI security, leaving Edge and the session out without Data protection", async () => {
		as(["ai_security.read"]);
		collector.mockResolvedValue({ data: [{ event_id: ID, occurred: "2026-11-07 10:00:00.500", app: "assistant", check_name: "output", kind: "secret", mode: "enforce", action: "redacted", count: 1 }], err: null });
		const res = await get(ID, "?source=ai_security");
		expect(res.status).toBe(200);
		expect(collector.mock.calls[0][0].query).toContain("shield360_ai_security_events");
		const { data } = await res.json();
		expect(data.event).toMatchObject({ source: "ai_security", ai: { check: "output", kind: "secret", action: "redacted" } });
		expect(data.hidden).toEqual(["edge", "spans"]);
		expect(data.session).toEqual({ reason: "hidden" });
		expect(data.request.link).toBe("none");
		expect(mockTraces).not.toHaveBeenCalled();
	});

	it("reads the masked snippet only where the environment stores content", async () => {
		as([RASP_READ]);
		await get(ID);
		expect(collector.mock.calls[0][0].query).toContain("'' AS snippet");
		collector.mockClear();
		(contentPolicyFor as jest.Mock).mockResolvedValue({ settings: { storeContent: true } });
		collector.mockResolvedValue({ data: [{ ...RASP_ROW, snippet: "GET /.git/config" }], err: null });
		const { data } = await (await get(ID)).json();
		expect(collector.mock.calls[0][0].query).toContain("snippet_expires_at > now()");
		expect(data.event.rasp.snippet).toBe("GET /.git/config");
	});

	it("keeps the event when part of the replay cannot be read", async () => {
		as([RASP_READ, "traces.read"]);
		mockTraces.mockResolvedValue({ data: null, err: "Code: 60. boom" });
		const res = await get(ID);
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.data.partial).toBe(true);
		expect(body.data.request.link).toBe("none");
		expect(JSON.stringify(body)).not.toContain("Code: 60");
	});
});

// SHIELD: security event page — an Edge event: one request's Edge events, by
// its trace id, read from the environment's own spans under Data protection;
// the request's log lines under Logs; full addresses only for the firewall.
describe("GET /api/app-security/events/[id]?source=waf", () => {
	const TRACE = "4bf92f3577b34da6a3ce929d0e0e4736";
	const WAF_ROW = {
		time: "2026-11-25 09:12:00.100",
		trace_id: TRACE,
		span_id: "e1",
		service: "shield360-edge",
		decision: "monitored",
		route: "base316-billing-app",
		app: "base316-billing",
		request_id: "rq1",
		method: "GET",
		server_address: "billing.base316.com",
		status_code: "404",
		rules: "",
		attacks: "",
		mode: "monitor",
		blocking_rule: "",
		edge_rule: "agent.detected",
		path: "/.git",
		client_network: "34.78.135.0/24",
		client_ip: "34.78.135.103",
		client_kind: "ai_attack_agent",
		agent_reason: "behavior",
		agent_signals: "git_probe,env_probe",
		agent_action: "",
	};
	const waf = (qs = "") => get(TRACE, `?source=waf&at=2026-11-25T09:12:00.100Z${qs}`);
	const logs = jest.requireMock("@/lib/platform/common").dataCollector as jest.Mock;

	beforeEach(() => {
		mockTraces.mockImplementation(async (sql: string) => {
			if (sql.includes("TraceId = {traceId:String}")) return { data: [WAF_ROW], err: null };
			if (sql.includes("TraceId = {trace:String}")) return { data: [{ ...EDGE_SPAN, trace_id: TRACE, client_ip: "34.78.135.103", client_network: "34.78.135.0/24" }], err: null };
			if (sql.includes("{client:String}")) return { data: [], err: null };
			return { data: [], err: null };
		});
		logs.mockResolvedValue({ data: [{ at: "2026-11-25 09:12:00.150", service: "base316-billing", severity: "WARN", body: "GET /.git 404", span_id: "a1" }], err: null });
	});

	it("needs Data protection, checked on the server", async () => {
		as(["traces.read", "logs.read"]);
		expect((await waf()).status).toBe(403);
		expect(mockTraces).not.toHaveBeenCalled();
	});

	it("reads the request's Edge events by its trace id, bound and bounded, with its logs", async () => {
		as([RASP_READ, "traces.read", "logs.read", ...FIREWALL]);
		const res = await waf();
		expect(res.status).toBe(200);
		const { data } = await res.json();
		const [sql, , config, options] = mockTraces.mock.calls.find(([q]) => String(q).includes("TraceId = {traceId:String}"))!;
		expect(sql).toContain("FROM db_cfg_a.otel_traces");
		expect(sql).not.toContain(TRACE);
		expect(config).toBe("cfg_a");
		expect(options.query_params).toMatchObject({ traceId: TRACE, start: expect.any(Number), end: expect.any(Number) });
		expect(options.query_params.end - options.query_params.start).toBeLessThanOrEqual(20 * 60 + 1);
		expect(data.event).toMatchObject({ source: "waf", eventId: TRACE, app: "base316-billing", traceId: TRACE });
		expect(data.event.waf.row).toMatchObject({ rule: "agent.detected", decision: "monitored", clientIp: "34.78.135.103", path: "/.git", agentSignals: ["git_probe", "env_probe"] });
		// The request's own log lines, by trace id, in the environment's logs.
		const [logParams, kind, tenant] = logs.mock.calls[0];
		expect(tenant).toBe("cfg_a");
		expect(kind).toBe("query");
		expect(logParams.query).toContain("FROM otel_logs");
		expect(logParams.query).toContain("TraceId = {traceId:String}");
		expect(logParams.query).not.toContain(TRACE);
		expect(logParams.query_params.traceId).toBe(TRACE);
		expect(data.logs).toMatchObject({ state: "ok", truncated: false, lines: [{ service: "base316-billing", severity: "WARN", body: "GET /.git 404" }] });
		// The replay ends on Edge's decision; an Edge event has no runtime check.
		expect(data.request.steps.some((s: { kind: string }) => s.kind === "check")).toBe(false);
		expect(data.request.steps.at(-1)).toMatchObject({ kind: "outcome", decision: "monitored" });
	});

	it("hides full addresses from people who may not change the firewall, and logs from people who may not read them", async () => {
		as([RASP_READ, "traces.read"]);
		const { data } = await (await waf()).json();
		expect(data.event.waf.row.clientIp).toBe("");
		expect(data.event.waf.row.clientNetwork).toBe("34.78.135.0/24");
		expect(JSON.stringify(data.event)).not.toContain("34.78.135.103");
		expect(data.logs).toEqual({ state: "hidden", lines: [], truncated: false });
		expect(logs).not.toHaveBeenCalled();
	});

	it("is not found when the request has no Edge event", async () => {
		as([RASP_READ]);
		mockTraces.mockResolvedValue({ data: [], err: null });
		expect((await waf()).status).toBe(404);
	});
});

// SHIELD: attack evidence — the input, the operation it reached and the code location, and the client's
// other attempts: read in the caller's own environment only, content only where it is stored.
describe("GET /api/app-security/events/[id] attack evidence", () => {
	const KEY = "sk-ant-" + "q".repeat(40);
	const EVIDENCE_ROW = { ...RASP_ROW, attack: "sql_injection", rule: "sqli.userinput", sink: "pg.query", input_key: "query.id", payload: `1 OR 1=1 -- ${KEY}`, operation: `SELECT * FROM t WHERE id = 1 OR 1=1 -- ${KEY}`, location: "src/db.ts:9", trace_id: "" };
	const OTHER = { event_id: "f".repeat(32), occurred: "2026-11-07 09:59:31.000", app: "shop", attack: "path_traversal", rule: "path.traversal", decision: "monitored", sink: "fs.readFile", input_key: "query.file", route: "/download", method: "GET", trace_id: "t0", payload: "../../etc/passwd" };
	const respond = (rows: { event: Record<string, unknown>; attempts: Record<string, unknown>[] }) =>
		collector.mockImplementation(async ({ query }: { query: string }) => ({ data: query.includes("trace_id IN {traces:Array(String)}") ? rows.attempts : [rows.event], err: null }));

	it("returns the input and the operation, masked again, only where the environment stores content", async () => {
		as([RASP_READ]);
		respond({ event: EVIDENCE_ROW, attempts: [] });
		let { data } = await (await get(ID)).json();
		expect(collector.mock.calls[0][0].query).toContain("'' AS payload");
		expect(collector.mock.calls[0][0].query).toContain("'' AS operation");
		expect(data.event.rasp).toMatchObject({ payload: null, operation: null, location: "src/db.ts:9" });

		collector.mockClear();
		(contentPolicyFor as jest.Mock).mockResolvedValue({ settings: { storeContent: true } });
		({ data } = await (await get(ID)).json());
		expect(collector.mock.calls[0][0].query).toMatch(/if\(payload != '' AND snippet_expires_at > now\(\), payload, ''\) AS payload/);
		expect(data.event.rasp.payload).toBe("1 OR 1=1 -- [api_key]");
		expect(data.event.rasp.operation).toBe("SELECT * FROM t WHERE id = 1 OR 1=1 -- [api_key]");
		expect(JSON.stringify(data)).not.toContain("qqqq");
	});

	it("lists the client's attempts across its session, in its own environment, oldest first", async () => {
		as([RASP_READ]);
		(contentPolicyFor as jest.Mock).mockResolvedValue({ settings: { storeContent: true } });
		respond({ event: EVIDENCE_ROW, attempts: [OTHER, { ...EVIDENCE_ROW, trace_id: "t1", payload: "1 OR 1=1" }] });
		const { data } = await (await get(ID)).json();
		const call = collector.mock.calls.find(([p]) => p.query.includes("trace_id IN"));
		expect(call[2]).toBe("cfg_a");
		expect(call[0].query).toContain("database_config_id = 'cfg_a'");
		expect(call[0].query).toMatch(/LIMIT 101/);
		expect([...call[0].query_params.traces].sort()).toEqual(["t0", "t1"]);
		expect(data.attempts.by).toBe("client");
		expect(data.attempts.items.map((a: { source: string; id: string; current: boolean; payload: string | null }) => [a.source, a.current, a.payload])).toEqual([
			["waf", false, null],
			["rasp", false, "../../etc/passwd"],
			// Edge flagged this event's own request too: it is listed, before the runtime check.
			["waf", false, null],
			["rasp", true, "1 OR 1=1"],
		]);
	});

	it("keeps attempts' inputs out where content is not stored, and leaves attempts out without Data protection", async () => {
		as([RASP_READ]);
		respond({ event: EVIDENCE_ROW, attempts: [OTHER] });
		const { data } = await (await get(ID)).json();
		expect(collector.mock.calls.find(([p]) => p.query.includes("trace_id IN"))[0].query).toContain("'' AS payload");
		expect(data.attempts.items.find((a: { source: string }) => a.source === "rasp").payload).toBeNull();

		collector.mockClear();
		as(["ai_security.read"]);
		collector.mockResolvedValue({ data: [{ event_id: ID, occurred: "2026-11-07 10:00:00.500", app: "assistant", check_name: "output", kind: "secret", mode: "enforce", action: "redacted", count: 1 }], err: null });
		const res = await (await get(ID, "?source=ai_security")).json();
		expect(res.data.attempts).toEqual({ reason: "hidden" });
		expect(collector.mock.calls.some(([p]) => p.query.includes("trace_id IN"))).toBe(false);
	});

	it("returns nothing for another organization's environment", async () => {
		as([RASP_READ], "org_b");
		respond({ event: EVIDENCE_ROW, attempts: [OTHER] });
		expect((await get(ID)).status).toBe(403);
		expect(collector).not.toHaveBeenCalled();
	});
});
