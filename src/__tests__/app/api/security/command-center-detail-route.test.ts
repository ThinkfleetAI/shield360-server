/**
 * @jest-environment node
 *
 * SHIELD: Security command center — the drill-downs of "Is anything
 * malicious?" (GET /api/security/command-center/detail).
 *
 *   - Malformed queries are 400s, refused before anything is read.
 *   - The route's gate and the environment's organization are checked; a
 *     selection from another organization is refused, another environment's
 *     detection is not found. Detections need analyst.read.
 *   - A tactic or attack reads the command center's window, a page of
 *     clients and their breakdown in two reads (never one per client), with
 *     clients masked to their network for anyone who may not block them.
 *   - Severity: open detections only, newest first, a page at a time, the
 *     page's alerts read once.
 *   - One detection: its evidence carries rule names and matched input names,
 *     never request values; addresses in the model's text are masked; people
 *     stay aliases; the related case is found by its evidence.
 */

const { model } = require("../../../fixtures/alerts-db.js");

const mockDb: Record<string, any> = {};
function resetDb() {
	for (const name of ["responseAction", "analystFinding", "alertEvent", "securityCase", "auditEvent", "user"]) {
		mockDb[name] = model(name, { defaults: () => ({ createdAt: new Date(), updatedAt: new Date() }) });
	}
	mockDb.securityCaseEvidence = model("securityCaseEvidence", {
		defaults: () => ({ createdAt: new Date() }),
		relations: { case: (row: { caseId: string }) => mockDb.securityCase.rows.find((c: { id: string }) => c.id === row.caseId) },
	});
	mockDb.databaseConfig = {
		findUnique: async ({ where }: any) =>
			({ db_a: { id: "db_a", projectId: "proj_a", project: { organisationId: "org_a" } }, db_b: { id: "db_b", projectId: "proj_b", project: { organisationId: "org_b" } } })[where.id as string] ?? null,
	};
}
resetDb();
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockDb;
	},
}));
const requireRouteAccess = jest.fn();
jest.mock("@/lib/access/route-access", () => ({
	requireRouteAccess: (...a: unknown[]) => requireRouteAccess(...a),
	withRouteAccess: (access: string, handler: (r: Request, c: unknown) => Promise<Response>, options?: unknown) => async (r: Request, c: unknown) => {
		const denied = await requireRouteAccess(access, r, options);
		return denied ?? handler(r, c);
	},
}));
jest.mock("@/lib/platform/collector/session", () => ({ requireCollectorSession: jest.fn() }));
const principal = { userId: "user_admin", organisationId: "org_a", permissions: ["*"] };
const mockPermissions = { currentPrincipal: jest.fn(async () => principal as { userId: string; organisationId: string; permissions: string[] }), allows: jest.fn((_grants: unknown, _key: string) => true) };
jest.mock("@/lib/rbac/permissions", () => ({
	currentPrincipal: (...a: unknown[]) => (mockPermissions.currentPrincipal as any)(...a),
	allows: (...a: unknown[]) => (mockPermissions.allows as any)(...a),
}));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "user_admin", organisationId: "org_a" })),
	organisationOfConfig: jest.fn(async () => "org_a"),
	writeAuditEvent: jest.fn(async () => undefined),
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
// The analyst's request scope (sessions) is not used here; only its error type is imported.
jest.mock("@/lib/platform/analyst/scope", () => ({ AnalystError: class extends Error {} }));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(async () => ({ data: [] })), dataCollector: jest.fn(async () => ({ data: [] })) }));
jest.mock("@/lib/platform/traces/clickhouse-read", () => ({ traceReadScope: jest.fn(async () => ({ table: "otel_traces", where: "1 = 1" })), queryScopedTracesSql: jest.fn(async () => ({ data: [] })) }));

import * as Detail from "@/app/api/security/command-center/detail/route";
import getMessage from "@/constants/messages";
import { intelligenceDataCollector } from "@/lib/platform/common";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { sccCache } from "@/lib/platform/security-command/cache";
import { queryScopedTracesSql } from "@/lib/platform/traces/clickhouse-read";

const m = getMessage();
const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const BASE = "https://app.shield360.ai/api/security/command-center/detail";
const get = (query: string) => (Detail.GET as unknown as (r: Request, c: unknown) => Promise<Response>)(new Request(`${BASE}?${query}`), { params: {} });
const holds = (keys: string[]) => mockPermissions.allows.mockImplementation((_g: unknown, key: string) => keys.includes(key));
const chTime = (d: Date) => d.toISOString().replace("T", " ").replace("Z", "");
const traceSql = () => mocked(queryScopedTracesSql).mock.calls.map((c) => ({ sql: String(c[0]), params: (c[3] as { query_params: Record<string, unknown> }).query_params }));

beforeEach(() => {
	resetDb();
	sccCache.clear();
	jest.clearAllMocks();
	requireRouteAccess.mockResolvedValue(null);
	mockPermissions.currentPrincipal.mockResolvedValue(principal);
	mockPermissions.allows.mockImplementation(() => true);
	mocked(requireCollectorSession).mockResolvedValue([null, { userId: "user_admin", databaseConfigId: "db_a" }]);
});

describe("input", () => {
	it.each([
		["kind=nope", "kind"],
		["kind=tactic&tactic=TA9999&window=1h", "tactic"],
		["kind=tactic&tactic=TA0043&window=7d", "window"],
		["kind=tactic&tactic=TA0043&window=1h&page=99", "page"],
		["kind=tactic&tactic=TA0043&window=1h&page=-1", "page"],
		["kind=attack&attack=drop%20table&window=1h", "attack"],
		["kind=severity&severity=urgent", "severity"],
		["kind=severity&severity=critical&cursor=%27or%201", "cursor"],
		["kind=finding&id=../../x", "id"],
	])("%s is a 400 naming %s, before anything is read", async (query, field) => {
		const res = await get(query);
		expect(res.status).toBe(400);
		expect((await res.json()).field).toBe(field);
		expect(requireCollectorSession).not.toHaveBeenCalled();
		expect(queryScopedTracesSql).not.toHaveBeenCalled();
	});
});

describe("authorization", () => {
	it("the route's gate refuses before anything is read", async () => {
		requireRouteAccess.mockResolvedValue(Response.json({ err: "no" }, { status: 403 }));
		const res = await get("kind=tactic&tactic=TA0043&window=1h");
		expect(res.status).toBe(403);
		expect(requireRouteAccess).toHaveBeenCalledWith("compliance.dataprotection.view", expect.anything(), { requireDbConfig: true });
		expect(queryScopedTracesSql).not.toHaveBeenCalled();
	});

	it("refuses an environment selected from another organization", async () => {
		mockPermissions.currentPrincipal.mockResolvedValue({ ...principal, organisationId: "org_b" });
		const res = await get("kind=tactic&tactic=TA0043&window=1h");
		expect(res.status).toBe(403);
		expect((await res.json()).err).toBe(m.RESPONSE_WRONG_ORGANIZATION);
		expect(queryScopedTracesSql).not.toHaveBeenCalled();
	});

	it("detections need analyst.read", async () => {
		holds(["collector.read"]);
		for (const q of ["kind=severity&severity=critical", "kind=finding&id=f1"]) {
			const res = await get(q);
			expect(res.status).toBe(403);
		}
	});

	it("another environment's detection is not found", async () => {
		mockDb.analystFinding.rows.push({ id: "f_other", databaseConfigId: "db_b", organisationId: "org_b", kind: "investigation", title: "x", summary: "", severity: "critical", confidence: "high", status: "new", subjects: [], evidence: {}, createdAt: new Date(), updatedAt: new Date() });
		const res = await get("kind=finding&id=f_other");
		expect(res.status).toBe(404);
	});
});

describe("tactic and attack", () => {
	const now = Date.now();
	const groupRows = [
		{ client: "198.51.100.7", network: "198.51.100.0/24", kind: "scanner", events: 5, blocked: 3, challenged: 1, allowed: 1, apps: ["shop"], routes: ["/login"], rules: ["deception.hit"], first: chTime(new Date(now - 600_000)), last: chTime(new Date(now - 60_000)) },
		{ client: "198.51.100.9", network: "198.51.100.0/24", kind: "scanner", events: 2, blocked: 0, challenged: 0, allowed: 2, apps: ["shop"], routes: ["/admin"], rules: ["deception.hit"], first: chTime(new Date(now - 900_000)), last: chTime(new Date(now - 120_000)) },
		{ client: "203.0.113.4", network: "203.0.113.0/24", kind: "bot", events: 1, blocked: 1, challenged: 0, allowed: 0, apps: ["api"], routes: ["/"], rules: ["bot.fake"], first: chTime(new Date(now - 300_000)), last: chTime(new Date(now - 30_000)) },
	];
	const breakdown = [
		{ client: "198.51.100.7", app: "shop", route: "/login", rule: "deception.hit", decision: "blocked", events: 3, last: chTime(new Date(now - 60_000)), rule_ids: [] },
		{ client: "198.51.100.9", app: "shop", route: "/admin", rule: "deception.hit", decision: "allowed", events: 2, last: chTime(new Date(now - 120_000)), rule_ids: [] },
		{ client: "203.0.113.4", app: "api", route: "/", rule: "bot.fake", decision: "blocked", events: 1, last: chTime(new Date(now - 30_000)), rule_ids: [] },
	];
	beforeEach(() => {
		mocked(queryScopedTracesSql).mockImplementation(async (sql: string) => ({ data: sql.includes("GROUP BY client, app") ? breakdown : groupRows }));
		mocked(intelligenceDataCollector).mockImplementation(async () => ({
			data: [
				{ app: "shop", attack: "deception", route: "/.env", rule: "decoy", decision: "blocked", events: 4, first: chTime(new Date(now - 500_000)), last: chTime(new Date(now - 50_000)) },
				{ app: "shop", attack: "sql_injection", route: "/q", rule: "sqli", decision: "monitored", events: 1, first: chTime(new Date(now - 500_000)), last: chTime(new Date(now - 50_000)) },
			],
		}));
	});

	it("reads one page of clients and their breakdown in two reads, over the window, masked for a caller who may not block", async () => {
		holds(["collector.read", "collector.manage", "cases.manage", "analyst.read"]);
		const res = await get("kind=tactic&tactic=TA0043&window=1h");
		expect(res.status).toBe(200);
		const { data } = await res.json();
		const reads = traceSql();
		expect(reads).toHaveLength(2);
		const [groups, rows] = reads;
		expect(groups.sql).toContain("LIMIT 21 OFFSET 0");
		expect(groups.params.categoryRules).toEqual(expect.arrayContaining(["deception.hit", "bot.fake"]));
		expect(Number(groups.params.end) - Number(groups.params.start)).toBeLessThanOrEqual(3601);
		expect(Math.abs(Number(groups.params.end) * 1000 - Date.now())).toBeLessThan(5000);
		// The breakdown asks for the page's clients by their raw key, in one read.
		expect(rows.params.clients).toEqual(["198.51.100.7", "198.51.100.9", "203.0.113.4"]);
		// No full address leaves the server: two clients on one network are one.
		expect(JSON.stringify(data)).not.toContain("198.51.100.7");
		expect(data.groups.map((g: { client: string }) => g.client)).toEqual(["203.0.113.0/24", "198.51.100.0/24"]);
		const net = data.groups.find((g: { client: string }) => g.client === "198.51.100.0/24");
		expect(net).toMatchObject({ masked: true, events: 7, blocked: 3, challenged: 1, allowed: 3 });
		expect(net.rows).toHaveLength(2);
		// RASP: only the attacks filed under the tactic.
		expect(data.rasp).toHaveLength(1);
		expect(data.rasp[0].rows.map((r: { attack: string }) => r.attack)).toEqual(["deception"]);
		const rasp = mocked(intelligenceDataCollector).mock.calls[0][0] as { query: string };
		expect(rasp.query).toContain("'db_a'");
		expect(data.can).toEqual({ act: true, cases: true, clientIps: false });
	});

	it("shows full addresses to a caller who may block them", async () => {
		const res = await get("kind=tactic&tactic=TA0043&window=24h");
		const { data } = await res.json();
		expect(data.groups.map((g: { client: string }) => g.client)).toEqual(["203.0.113.4", "198.51.100.7", "198.51.100.9"]);
		const [groups] = traceSql();
		expect(Number(groups.params.end) - Number(groups.params.start)).toBeGreaterThan(86_000);
	});

	it("pages: the next page offsets the read and does not read RASP again", async () => {
		const res = await get("kind=attack&attack=sqli&window=1h&page=2");
		expect(res.status).toBe(200);
		const [groups] = traceSql();
		expect(groups.sql).toContain("LIMIT 21 OFFSET 40");
		expect(groups.params.attack).toBe("sqli");
		expect(intelligenceDataCollector).not.toHaveBeenCalled();
	});

	it("a failed Edge read says so instead of failing the panel", async () => {
		mocked(queryScopedTracesSql).mockResolvedValue({ err: "boom" });
		const res = await get("kind=attack&attack=deception&window=1h");
		const { data } = await res.json();
		expect(res.status).toBe(200);
		expect(data.failed.edge).toBe(true);
		expect(data.rasp).toHaveLength(1);
	});
});

describe("severity", () => {
	beforeEach(() => {
		const base = Date.now();
		for (let i = 0; i < 25; i++) {
			mockDb.analystFinding.rows.push({
				id: `f${String(i).padStart(2, "0")}`,
				databaseConfigId: "db_a",
				organisationId: "org_a",
				kind: "investigation",
				title: `Investigation ${i} from 198.51.100.${i}`,
				summary: "",
				severity: "critical",
				confidence: "high",
				status: i === 3 ? "dismissed" : "new",
				subjects: [],
				evidence: {},
				alertEventId: `a${i}`,
				createdAt: new Date(base - i * 60_000),
				updatedAt: new Date(),
			});
			mockDb.alertEvent.rows.push({ id: `a${i}`, organisationId: "org_a", kind: "rasp.attack", attributes: { app: "shop", attack: "sql_injection", rule: "sqli-1" }, firedAt: new Date(base - i * 60_000 - 1000), lastSeenAt: new Date(base - i * 60_000), occurrences: 2 });
		}
		mockDb.analystFinding.rows.push({ id: "f_warn", databaseConfigId: "db_a", organisationId: "org_a", kind: "investigation", title: "w", summary: "", severity: "warning", confidence: "low", status: "new", subjects: [], evidence: {}, createdAt: new Date(), updatedAt: new Date() });
	});

	it("lists the open ones of that severity, newest first, a page at a time, with each alert read once per page", async () => {
		holds(["analyst.read", "collector.read"]);
		const spy = jest.spyOn(mockDb.alertEvent, "findMany");
		const res = await get("kind=severity&severity=critical");
		const { data } = await res.json();
		expect(data.total).toBe(24);
		expect(data.rows).toHaveLength(20);
		expect(data.rows[0]).toMatchObject({ id: "f00", app: "shop", rule: "sqli-1", count: 2 });
		expect(data.rows.some((r: { id: string }) => r.id === "f03")).toBe(false);
		expect(spy).toHaveBeenCalledTimes(1);
		// Addresses in titles are masked for someone who may not block.
		expect(data.rows[1].title).toContain("198.51.100.0/24");
		const next = await (await get(`kind=severity&severity=critical&cursor=${data.nextCursor}`)).json();
		expect(next.data.rows).toHaveLength(4);
		expect(next.data.nextCursor).toBeNull();
	});
});

describe("one detection", () => {
	beforeEach(() => {
		const now = Date.now();
		mockDb.analystFinding.rows.push({
			id: "f1",
			databaseConfigId: "db_a",
			organisationId: "org_a",
			kind: "investigation",
			title: "Investigation: SQL injection in shop",
			summary: "The client 198.51.100.7 sent SQL injection to /q; person-1 owns the app.",
			severity: "critical",
			confidence: "high",
			status: "new",
			subjects: [{ alias: "person-1", key: "Ana Lopez", type: "person" }],
			evidence: {},
			alertEventId: "a1",
			model: "claude",
			createdAt: new Date(now - 60_000),
			updatedAt: new Date(),
		});
		mockDb.alertEvent.rows.push({ id: "a1", organisationId: "org_a", kind: "rasp.attack", attributes: { app: "shop", attack: "sql_injection", rule: "sqli-1", decision: "monitored", route: "/q", count: 3 }, firedAt: new Date(now - 600_000), lastSeenAt: new Date(now - 60_000), occurrences: 3 });
		mockDb.securityCase.rows.push({ id: "case_1", databaseConfigId: "db_a", title: "SQLi on shop", status: "investigating", severity: "high" });
		mockDb.securityCaseEvidence.rows.push({ id: "ev1", caseId: "case_1", databaseConfigId: "db_a", kind: "story", ref: "f1", createdAt: new Date() });
		mockDb.securityCaseEvidence.rows.push({ id: "ev2", caseId: "case_x", databaseConfigId: "db_b", kind: "story", ref: "f1", createdAt: new Date(now + 1000) });
		mocked(queryScopedTracesSql).mockImplementation(async (sql: string) => ({
			data: sql.includes("AS address")
				? [{ address: "198.51.100.7", kind: "scanner", events: 3, last: chTime(new Date(now - 60_000)) }]
				: [{ time: chTime(new Date(now - 60_000)), decision: "monitored", route: "/q", app: "shop", method: "GET", status_code: "200", rules: "942100", attacks: "sqli", edge_rule: "waf.matched", targets: "ARGS:id", client_network: "198.51.100.0/24", client_ip: "198.51.100.7" }],
		}));
		mocked(intelligenceDataCollector).mockImplementation(async ({ query }: { query: string }) => ({
			data: query.includes("toStartOfInterval") ? [{ at: chTime(new Date(now - 300_000)), blocked: 0, allowed: 3 }] : [{ occurred: chTime(new Date(now - 60_000)), route: "/q", method: "GET", rule: "sqli-1", attack: "sql_injection", sink: "pg.query", decision: "monitored", count: 3 }],
		}));
	});

	it("shows what happened, MITRE, timeline, evidence and the related case, without addresses or names for a reader who may not see them", async () => {
		// analyst.read without collector.read: people stay aliases (as on the analyst's own pages).
		holds(["analyst.read", "cases.read"]);
		const res = await get("kind=finding&id=f1");
		expect(res.status).toBe(200);
		const { data } = await res.json();
		const text = JSON.stringify(data);
		expect(text).not.toContain("198.51.100.7");
		expect(text).not.toContain("Ana Lopez");
		expect(data.finding.summary).toContain("198.51.100.0/24");
		expect(data.finding.investigated).toBe(true);
		expect(data.tactic).toEqual({ id: "TA0001", name: "Initial Access" });
		expect(data.alert).toMatchObject({ app: "shop", route: "/q", attack: "sql_injection", attempts: 3 });
		expect(data.subjects).toEqual([{ alias: "person-1", type: "person" }]);
		expect(data.sources).toEqual([expect.objectContaining({ client: "198.51.100.0/24", masked: true })]);
		expect(data.timeline).toHaveLength(1);
		const edge = data.evidence.find((e: { source: string }) => e.source === "edge");
		expect(edge).toMatchObject({ rule: "waf.matched", ruleIds: ["942100"], targets: ["ARGS:id"], client: "198.51.100.0/24" });
		expect(data.evidence.find((e: { source: string }) => e.source === "rasp")).toMatchObject({ sink: "pg.query", rule: "sqli-1" });
		// The case in this environment, never another's.
		expect(data.relatedCase).toEqual({ id: "case_1", title: "SQLi on shop", status: "investigating", severity: "high" });
		expect(data.can).toMatchObject({ triage: false, act: false, cases: false });
		// The evidence reads are bounded: a LIMIT on each, the alert's own window.
		for (const r of traceSql()) expect(r.sql).toMatch(/LIMIT \d+/);
		const edgeRead = traceSql()[0];
		expect(Number(edgeRead.params.end) - Number(edgeRead.params.start)).toBeLessThanOrEqual(86_400);
		// The collector reads name the tenant and pass the app and attack as parameters.
		for (const c of mocked(intelligenceDataCollector).mock.calls) {
			expect((c[0] as { query: string }).query).toContain("'db_a'");
			expect((c[0] as { query_params: Record<string, string> }).query_params).toEqual({ app: "shop", attack: "sql_injection" });
		}
	});

	it("a triager who may block sees full addresses and the actions", async () => {
		const res = await get("kind=finding&id=f1");
		const { data } = await res.json();
		expect(data.sources[0].client).toBe("198.51.100.7");
		expect(data.can).toMatchObject({ triage: true, act: true, cases: true, investigate: false });
	});
});
