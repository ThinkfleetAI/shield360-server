/**
 * @jest-environment node
 *
 * SHIELD: Security command center routes (app/api/security/command-center).
 *
 *   - The read needs the runtime-protection view permission; the actions
 *     need collector.manage; cases need cases.manage. A refusal stops the
 *     request before anything is read or changed.
 *   - The environment is the session's; one selected from another
 *     organization is refused, and another environment's records are not
 *     found.
 *   - Malformed JSON and invalid fields are 400s.
 *   - Block and Challenge hold the response rules' guardrails: TTL, allow
 *     list, private and wide ranges, addresses the organization's people used
 *     in the last 7 days, the caller's own. Someone who may not see full
 *     addresses acts on networks only.
 *   - The decision queue: approve (a person's block for the record's TTL),
 *     dismiss; neither changes what the rule recorded.
 *   - Open case: one case per client, sealed subject, title by network;
 *     Build attack story queues the story.
 *   - Changes are audited with the network, never the address.
 */

const { model } = require("../../../fixtures/alerts-db.js");

const mockDb: Record<string, any> = {};
function resetDb() {
	for (const name of [
		"responseRule",
		"responseAction",
		"responseAllowEntry",
		"responseSettings",
		"edgeSettings",
		"edgeInstance",
		"raspSetting",
		"auditEvent",
		"securityCase",
		"securityCaseEvidence",
		"securityCaseEvent",
		"analystFinding",
		"user",
	]) {
		mockDb[name] = model(name, {
			defaults: () => ({ createdAt: new Date(), updatedAt: new Date() }),
			unique: name === "responseAllowEntry" ? [["databaseConfigId", "value"]] : name === "responseSettings" ? [["organisationId"]] : [],
		});
	}
	mockDb.auditEvent.findMany = async () => mockConsoleAddresses.map((ip) => ({ ip }));
	mockDb.databaseConfig = {
		findUnique: async ({ where }: any) =>
			({ db_a: { id: "db_a", projectId: "proj_a", project: { organisationId: "org_a" } }, db_b: { id: "db_b", projectId: "proj_b", project: { organisationId: "org_b" } } })[where.id as string] ?? null,
	};
}
let mockConsoleAddresses: string[] = [];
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
const mockPermissions = { currentPrincipal: jest.fn(async () => principal), allows: jest.fn((_grants: unknown, _key: string) => true) };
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
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(async () => ({ data: [] })), dataCollector: jest.fn(async () => ({ data: [] })) }));
jest.mock("@/lib/platform/traces/clickhouse-read", () => ({ traceReadScope: jest.fn(async () => ({ table: "otel_traces", where: "1 = 1" })), queryScopedTracesSql: jest.fn(async () => ({ data: [] })) }));
const mockStory = jest.fn(async (..._a: unknown[]) => null as null | { err: string; status: number });
jest.mock("@/lib/platform/analyst/case-investigation/attack-story/queue", () => ({ requestAttackStory: (...a: unknown[]) => mockStory(...a) }));
jest.mock("@/lib/platform/analyst/case-investigation/queue", () => ({ queueCaseInvestigation: jest.fn(async () => undefined) }));

import * as Root from "@/app/api/security/command-center/route";
import * as Actions from "@/app/api/security/command-center/actions/route";
import * as Cases from "@/app/api/security/command-center/cases/route";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { writeAuditEvent } from "@/lib/audit/record";
import { sccCache } from "@/lib/platform/security-command/cache";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const BASE = "https://app.shield360.ai/api/security/command-center";
type Handler = (r: Request, c: unknown) => Promise<Response>;
const req = (method: string, path = "", body?: unknown, headers: Record<string, string> = {}) =>
	new Request(`${BASE}${path}`, { method, headers: { "content-type": "application/json", ...headers }, ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }) });
const call = (h: unknown, r: Request) => (h as Handler)(r, { params: {} });
const audits = () => mocked(writeAuditEvent).mock.calls.map((c) => c[0] as { action: string; metadata?: Record<string, unknown> });
const later = () => new Date(Date.now() + 3_600_000);

/** Permissions the caller holds, by key; anything else is refused. */
const holds = (keys: string[]) => mockPermissions.allows.mockImplementation((_g: unknown, key: string) => keys.includes(key));

beforeEach(() => {
	resetDb();
	sccCache.clear();
	mockConsoleAddresses = [];
	jest.clearAllMocks();
	requireRouteAccess.mockResolvedValue(null);
	mockPermissions.currentPrincipal.mockResolvedValue(principal);
	mockPermissions.allows.mockImplementation(() => true);
	mockStory.mockResolvedValue(null);
	mocked(requireCollectorSession).mockResolvedValue([null, { userId: "user_admin", databaseConfigId: "db_a" }]);
});

describe("authorization", () => {
	it("each route asks for its own permission", async () => {
		await call(Root.GET, req("GET"));
		expect(requireRouteAccess).toHaveBeenLastCalledWith("compliance.dataprotection.view", expect.anything(), expect.objectContaining({ requireDbConfig: true }));
		await call(Actions.POST, req("POST", "/actions", { op: "block", target: "198.51.100.7" }));
		expect(requireRouteAccess).toHaveBeenLastCalledWith("collector.manage", expect.anything(), expect.objectContaining({ requireDbConfig: true }));
		await call(Cases.POST, req("POST", "/cases", { client: "198.51.100.7" }));
		expect(requireRouteAccess).toHaveBeenLastCalledWith("cases.manage", expect.anything(), expect.objectContaining({ requireDbConfig: true }));
	});

	it("a refusal stops the request before anything is read or changed", async () => {
		requireRouteAccess.mockResolvedValue(Response.json({ err: "no" }, { status: 403 }));
		expect((await call(Root.GET, req("GET"))).status).toBe(403);
		expect((await call(Actions.POST, req("POST", "/actions", { op: "block", target: "198.51.100.7" }))).status).toBe(403);
		expect((await call(Cases.POST, req("POST", "/cases", { client: "198.51.100.7" }))).status).toBe(403);
		expect(mockDb.responseAction.rows).toHaveLength(0);
		expect(mockDb.securityCase.rows).toHaveLength(0);
		expect(requireCollectorSession).not.toHaveBeenCalled();
	});

	it("refuses an environment of another organization", async () => {
		mocked(requireCollectorSession).mockResolvedValue([null, { userId: "user_admin", databaseConfigId: "db_b" }]);
		expect((await call(Root.GET, req("GET"))).status).toBe(403);
		expect((await call(Actions.POST, req("POST", "/actions", { op: "block", target: "198.51.100.7" }))).status).toBe(403);
		expect((await call(Cases.POST, req("POST", "/cases", { client: "198.51.100.7" }))).status).toBe(403);
		expect(mockDb.responseAction.rows).toHaveLength(0);
	});

	it("never shows or acts on another environment's records", async () => {
		await mockDb.responseAction.create({ data: { databaseConfigId: "db_b", organisationId: "org_b", targetKind: "client_ip", target: "198.51.100.9", intended: "block", outcome: "pending_approval", ruleName: "Other", createdAt: new Date() } });
		const other = await mockDb.responseAction.create({ data: { databaseConfigId: "db_b", targetKind: "client_ip", target: "198.51.100.8", intended: "block", outcome: "monitored", reason: null, ttlMinutes: 60 } });
		const body = await (await call(Root.GET, req("GET"))).json();
		expect(JSON.stringify(body)).not.toContain("198.51.100.9");
		expect((await call(Actions.POST, req("POST", "/actions", { op: "dismiss", actionId: other.id }))).status).toBe(404);
		expect((await call(Actions.POST, req("POST", "/actions", { op: "block", target: "198.51.100.8", sourceActionId: other.id }))).status).toBe(404);
		expect(mockDb.responseAction.rows.find((r: any) => r.id === other.id).reason).toBeNull();
	});
});

describe("the read", () => {
	it("400 on a bad window", async () => {
		expect((await call(Root.GET, req("GET", "?window=7d"))).status).toBe(400);
	});

	it("a new environment answers with the setup checklist flags and empty parts", async () => {
		const res = await call(Root.GET, req("GET", "?window=24h"));
		expect(res.status).toBe(200);
		const { data } = await res.json();
		expect(data.window).toBe("24h");
		expect(data.setup).toEqual({ edge: false, waf: false, rasp: false, rules: false });
		expect(data.feed).toEqual([]);
		expect(data.can).toEqual({ act: true, cases: true, clientIps: true });
	});

	it("parts the role does not reach say so; addresses are masked for those who may not block", async () => {
		await mockDb.responseAction.create({ data: { databaseConfigId: "db_a", targetKind: "client_ip", target: "198.51.100.7", intended: "block", outcome: "blocked", ruleName: "Scanners", expiresAt: later(), createdAt: new Date() } });
		holds(["collector.read"]);
		const { data } = await (await call(Root.GET, req("GET"))).json();
		expect(data.cases).toEqual({ state: "denied" });
		expect(data.detections).toEqual({ state: "denied" });
		expect(data.ai).toEqual({ state: "denied" });
		expect(data.can).toEqual({ act: false, cases: false, clientIps: false });
		expect(data.blocks.data[0].target).toBe("198.51.100.0/24");
		expect(JSON.stringify(data)).not.toContain("198.51.100.7");
	});
});

describe("block and challenge", () => {
	it("400 on malformed JSON and on invalid fields", async () => {
		expect((await call(Actions.POST, req("POST", "/actions", "{not json"))).status).toBe(400);
		expect((await call(Actions.POST, req("POST", "/actions", { op: "block", target: "198.51.100.7", ttlMinutes: 0 }))).status).toBe(400);
		expect((await call(Actions.POST, req("POST", "/actions", { op: "erase" }))).status).toBe(400);
	});

	it("blocks a client on the response rules' list for its TTL, audited by network", async () => {
		const res = await call(Actions.POST, req("POST", "/actions", { op: "block", target: "198.51.100.7", ttlMinutes: 15 }));
		expect(res.status).toBe(201);
		const row = mockDb.responseAction.rows[0];
		expect(row).toMatchObject({ databaseConfigId: "db_a", organisationId: "org_a", target: "198.51.100.7", outcome: "blocked", decidedBy: "person", decidedByUserId: "user_admin", ttlMinutes: 15, ruleId: "command-center" });
		expect(row.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(15 * 60_000);
		const audit = audits().find((a) => a.action === "security_command.block");
		expect(audit?.metadata).toMatchObject({ network: "198.51.100.0/24", ttlMinutes: 15 });
		expect(JSON.stringify(audit)).not.toContain("198.51.100.7");
		// Asking again does not double it.
		const again = await call(Actions.POST, req("POST", "/actions", { op: "challenge", target: "198.51.100.7" }));
		expect(again.status).toBe(200);
		expect((await again.json()).data.existing).toBe(true);
		expect(mockDb.responseAction.rows).toHaveLength(1);
	});

	it.each([
		["a private address", "10.0.0.5", "protected"],
		["loopback", "127.0.0.1", "protected"],
		["a network wider than /24", "198.51.0.0/16", "protected"],
		["something that is not an address", "example.com", "invalid"],
	])("refuses %s", async (_label, target, reason) => {
		const res = await call(Actions.POST, req("POST", "/actions", { op: "block", target }));
		expect(res.status).toBe(409);
		expect((await res.json()).reason).toBe(reason);
		expect(mockDb.responseAction.rows).toHaveLength(0);
	});

	it("refuses the caller's own address, an allow-listed one and one the organization's people used", async () => {
		let res = await call(Actions.POST, req("POST", "/actions", { op: "block", target: "198.51.100.7" }, { "x-forwarded-for": "198.51.100.7" }));
		expect((await res.json()).reason).toBe("caller_address");
		await mockDb.responseAllowEntry.create({ data: { databaseConfigId: "db_a", value: "198.51.100.0/24" } });
		res = await call(Actions.POST, req("POST", "/actions", { op: "block", target: "198.51.100.8" }));
		expect((await res.json()).reason).toBe("allow_listed");
		mockConsoleAddresses = ["192.0.2.44"];
		res = await call(Actions.POST, req("POST", "/actions", { op: "challenge", target: "192.0.2.44" }));
		expect((await res.json()).reason).toBe("protected");
		expect(mockDb.responseAction.rows).toHaveLength(0);
	});

	it("someone who sees networks only may act on a network, not a single address", async () => {
		holds(["collector.manage"]);
		const res = await call(Actions.POST, req("POST", "/actions", { op: "block", target: "198.51.100.7" }));
		expect(res.status).toBe(403);
		expect(mockDb.responseAction.rows).toHaveLength(0);
		expect((await call(Actions.POST, req("POST", "/actions", { op: "block", target: "198.51.100.0/24" }))).status).toBe(201);
	});
});

describe("the decision queue", () => {
	const queued = (over: Record<string, unknown> = {}) =>
		mockDb.responseAction.create({
			data: { databaseConfigId: "db_a", organisationId: "org_a", targetKind: "client_ip", target: "198.51.100.7", intended: "block", mode: "monitor", outcome: "monitored", reason: null, ttlMinutes: 30, ruleId: "r1", ruleName: "Scanners", trigger: "path_scan", observed: 40, threshold: 30, windowSeconds: 60, createdAt: new Date(), ...over },
		});

	it("lists a would-block and approves it as a person's block for the record's TTL", async () => {
		const q = await queued();
		const { data } = await (await call(Root.GET, req("GET"))).json();
		expect(data.queue.data.map((i: { id: string; kind: string }) => [i.id, i.kind])).toEqual([[q.id, "would_block"]]);
		const res = await call(Actions.POST, req("POST", "/actions", { op: "block", target: "198.51.100.7", ttlMinutes: 1440, sourceActionId: q.id }));
		expect(res.status).toBe(201);
		const made = mockDb.responseAction.rows.find((r: any) => r.decidedBy === "person");
		expect(made).toMatchObject({ outcome: "blocked", ttlMinutes: 30, ruleId: "r1" });
		const source = mockDb.responseAction.rows.find((r: any) => r.id === q.id);
		expect(source).toMatchObject({ outcome: "monitored", reason: "approved" });
		const after = await (await call(Root.GET, req("GET"))).json();
		expect(after.data.queue.data).toEqual([]);
	});

	it("a masked approver may approve the record they were shown", async () => {
		const q = await queued();
		holds(["collector.manage", "collector.read"]);
		const res = await call(Actions.POST, req("POST", "/actions", { op: "block", target: "198.51.100.0/24", sourceActionId: q.id }));
		expect(res.status).toBe(201);
		expect(mockDb.responseAction.rows.find((r: any) => r.decidedBy === "person").target).toBe("198.51.100.7");
	});

	it("refuses an approval naming another client", async () => {
		const q = await queued();
		const res = await call(Actions.POST, req("POST", "/actions", { op: "block", target: "203.0.113.5", sourceActionId: q.id }));
		expect((await res.json()).reason).toBe("mismatch");
		expect(mockDb.responseAction.rows).toHaveLength(1);
	});

	it("dismiss takes a record off the queue and keeps what the rule recorded; twice is a conflict", async () => {
		const q = await queued({ aiVerdict: { isAttack: true, confidence: 0.6, category: "T1595", reasoning: "" }, outcome: "alerted", intended: "alert" });
		expect((await call(Actions.POST, req("POST", "/actions", { op: "dismiss", actionId: q.id }))).status).toBe(200);
		expect(mockDb.responseAction.rows[0]).toMatchObject({ outcome: "alerted", reason: "dismissed", decidedByUserId: "user_admin" });
		expect((await call(Actions.POST, req("POST", "/actions", { op: "dismiss", actionId: q.id }))).status).toBe(409);
		expect(audits().map((a) => a.action)).toContain("security_command.dismiss");
	});
});

describe("open case and build attack story", () => {
	it("400 on malformed JSON and a client that is not an address", async () => {
		expect((await call(Cases.POST, req("POST", "/cases", "{"))).status).toBe(400);
		expect((await call(Cases.POST, req("POST", "/cases", { client: "not-an-ip" }))).status).toBe(400);
		expect((await call(Cases.POST, req("POST", "/cases", { client: "198.51.100.7", windowHours: 5 }))).status).toBe(400);
	});

	it("opens one case per client, titled by network, with the client sealed as its subject", async () => {
		const res = await call(Cases.POST, req("POST", "/cases", { client: "198.51.100.7" }));
		expect(res.status).toBe(201);
		const row = mockDb.securityCase.rows[0];
		expect(row).toMatchObject({ databaseConfigId: "db_a", subjectType: "machine", title: "Attack from 198.51.100.0/24", source: "manual" });
		expect(row.subjectHash).toBeTruthy();
		expect(JSON.stringify(row)).not.toContain("198.51.100.7");
		const again = await call(Cases.POST, req("POST", "/cases", { client: "198.51.100.7" }));
		expect(again.status).toBe(200);
		expect((await again.json()).data.existing).toBe(true);
		expect(mockDb.securityCase.rows).toHaveLength(1);
		expect(mockStory).not.toHaveBeenCalled();
	});

	it("builds the attack story on the case, and passes on a refusal", async () => {
		const res = await call(Cases.POST, req("POST", "/cases", { client: "198.51.100.7", story: true, windowHours: 6 }));
		const { data } = await res.json();
		expect(mockStory).toHaveBeenCalledWith("db_a", data.caseId, "user_admin", 6);
		expect(data.story).toBe(true);
		mockStory.mockResolvedValue({ err: "The analyst is off.", status: 409 });
		const refused = await (await call(Cases.POST, req("POST", "/cases", { client: "198.51.100.7", story: true }))).json();
		expect(refused.data).toMatchObject({ story: false, storyError: "The analyst is off." });
	});

	it("someone who sees networks only may open a case about a network, not an address", async () => {
		holds(["cases.manage"]);
		expect((await call(Cases.POST, req("POST", "/cases", { client: "198.51.100.7" }))).status).toBe(403);
		expect((await call(Cases.POST, req("POST", "/cases", { client: "198.51.100.0/24" }))).status).toBe(201);
	});
});
