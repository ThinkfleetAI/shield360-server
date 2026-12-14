/**
 * @jest-environment node
 *
 * SHIELD: response rules routes (app/api/response-rules).
 *
 *   - Reads need collector.read; every change needs collector.manage; the
 *     AI setting is checked against the organization role alone.
 *   - The environment is the session's; one selected from another
 *     organization is refused, and ids of another environment are not found.
 *   - Malformed JSON and invalid fields are 400s.
 *   - Someone who may not block sees masked client addresses.
 *   - Changes are audited.
 *
 * SHIELD: one rules engine — the cases above run under the rollback flag
 * (SHIELD360_THRESHOLD_RULES_SOURCE=legacy), where the routes behave exactly
 * as before. "one rules engine" below: by default rule writes are 409
 * `managed_by_rules_engine` behind the same permissions, the read lists the
 * rule set's threshold rules in the old shape, and allow list, activity
 * actions and the AI setting are unchanged.
 */

const { model } = require("../../../fixtures/alerts-db.js");

const mockDb: Record<string, any> = {};
function resetDb() {
	for (const name of ["responseRule", "responseAction", "responseAllowEntry", "responseSettings", "responseRuleRun", "edgeSettings", "auditEvent", "securityRuleSetVersion"]) {
		mockDb[name] = model(name, {
			defaults: () => ({ createdAt: new Date(), updatedAt: new Date() }),
			unique: name === "responseAllowEntry" ? [["databaseConfigId", "value"]] : name === "responseSettings" ? [["organisationId"]] : name === "securityRuleSetVersion" ? [["databaseConfigId", "version"]] : [],
		});
	}
	mockDb.$transaction = async (fn: (tx: unknown) => unknown) => fn(mockDb);
	mockDb.auditEvent.findMany = async () => [];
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
const mockPermissions = { currentPrincipal: jest.fn(async () => principal), allows: jest.fn(() => true) };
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

import * as Root from "@/app/api/response-rules/route";
import * as One from "@/app/api/response-rules/[ruleId]/route";
import * as Allow from "@/app/api/response-rules/allow-list/route";
import * as Act from "@/app/api/response-rules/actions/[actionId]/route";
import * as Settings from "@/app/api/response-rules/settings/route";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { writeAuditEvent } from "@/lib/audit/record";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const BASE = "https://app.shield360.ai/api/response-rules";
type Handler = (r: Request, c: unknown) => Promise<Response>;
const req = (method: string, path = "", body?: unknown, headers: Record<string, string> = {}) =>
	new Request(`${BASE}${path}`, { method, headers: { "content-type": "application/json", ...headers }, ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }) });
const call = (h: unknown, r: Request, params: Record<string, string> = {}) => (h as Handler)(r, { params });
const RULE = { name: "Scanners", trigger: "path_scan", groupBy: "client_ip", threshold: 30, action: "block" };
const audited = () => mocked(writeAuditEvent).mock.calls.map((c) => (c[0] as { action: string }).action);

beforeEach(() => {
	process.env.SHIELD360_THRESHOLD_RULES_SOURCE = "legacy";
	resetDb();
	jest.clearAllMocks();
	requireRouteAccess.mockResolvedValue(null);
	mockPermissions.currentPrincipal.mockResolvedValue(principal);
	mockPermissions.allows.mockReturnValue(true);
	mocked(requireCollectorSession).mockResolvedValue([null, { userId: "user_admin", databaseConfigId: "db_a" }]);
});

describe("authorization", () => {
	it("reads with collector.read and changes with collector.manage", async () => {
		await call(Root.GET, req("GET"));
		expect(requireRouteAccess).toHaveBeenLastCalledWith("collector.read", expect.anything());
		for (const [h, r, p] of [
			[Root.POST, req("POST", "", RULE), {}],
			[One.PUT, req("PUT", "/r1", RULE), { ruleId: "r1" }],
			[One.DELETE, req("DELETE", "/r1"), { ruleId: "r1" }],
			[Allow.POST, req("POST", "/allow-list", { value: "203.0.113.7" }), {}],
			[Allow.DELETE, req("DELETE", "/allow-list?id=x"), {}],
			[Act.POST, req("POST", "/actions/a1", { op: "undo" }), { actionId: "a1" }],
		] as [unknown, Request, Record<string, string>][]) {
			requireRouteAccess.mockClear();
			await call(h, r, p);
			expect(requireRouteAccess).toHaveBeenCalledWith("collector.manage", expect.anything());
		}
		await call(Settings.PUT, req("PUT", "/settings", { aiAutoBlock: true }));
		expect(requireRouteAccess).toHaveBeenLastCalledWith("collector.manage", expect.anything(), { organisationWide: true });
		await call(Settings.GET, req("GET", "/settings"));
		expect(requireRouteAccess).toHaveBeenLastCalledWith("collector.read", expect.anything(), { organisationWide: true });
	});

	it("a refusal stops the request before anything changes", async () => {
		requireRouteAccess.mockResolvedValue(Response.json({ err: "no" }, { status: 403 }));
		expect((await call(Root.POST, req("POST", "", RULE))).status).toBe(403);
		expect((await call(Settings.PUT, req("PUT", "/settings", { aiAutoBlock: true }))).status).toBe(403);
		expect(mockDb.responseRule.rows).toHaveLength(0);
		expect(mockDb.responseSettings.rows).toHaveLength(0);
	});

	it("refuses an environment of another organization", async () => {
		mocked(requireCollectorSession).mockResolvedValue([null, { userId: "user_admin", databaseConfigId: "db_b" }]);
		expect((await call(Root.GET, req("GET"))).status).toBe(403);
		expect((await call(Root.POST, req("POST", "", RULE))).status).toBe(403);
		expect(mockDb.responseRule.rows).toHaveLength(0);
	});

	it("cannot reach another environment's rule, entry or action", async () => {
		const other = await mockDb.responseRule.create({ data: { ...RULE, databaseConfigId: "db_b", projectId: "proj_b", organisationId: "org_b", mode: "monitor", windowSeconds: 60, blockTtlMinutes: 60, cooldownMinutes: 15, enabled: true, requireApproval: false } });
		const entry = await mockDb.responseAllowEntry.create({ data: { databaseConfigId: "db_b", value: "203.0.113.7" } });
		const action = await mockDb.responseAction.create({ data: { databaseConfigId: "db_b", targetKind: "client_ip", target: "203.0.113.9", outcome: "blocked", expiresAt: new Date(Date.now() + 60_000) } });
		expect((await call(One.PUT, req("PUT", `/${other.id}`, RULE), { ruleId: other.id })).status).toBe(404);
		expect((await call(One.DELETE, req("DELETE", `/${other.id}`), { ruleId: other.id })).status).toBe(404);
		expect((await call(Allow.DELETE, req("DELETE", `/allow-list?id=${entry.id}`))).status).toBe(404);
		expect((await call(Act.POST, req("POST", `/actions/${action.id}`, { op: "undo" }), { actionId: action.id })).status).toBe(404);
		expect(mockDb.responseRule.rows[0].name).toBe("Scanners");
		expect(mockDb.responseAction.rows[0].outcome).toBe("blocked");
	});

	it("the AI setting is the caller's organization's, never one named in the request", async () => {
		await call(Settings.PUT, req("PUT", "/settings", { aiAutoBlock: true, aiThreshold: 0.95, organisationId: "org_b" }));
		expect(mockDb.responseSettings.rows).toEqual([expect.objectContaining({ organisationId: "org_a", aiAutoBlock: true, aiThreshold: 0.95 })]);
		mockPermissions.currentPrincipal.mockResolvedValue({ ...principal, organisationId: "org_b" });
		const res = await call(Settings.GET, req("GET", "/settings"));
		expect(await res.json()).toMatchObject({ aiAutoBlock: false });
	});
});

describe("input", () => {
	it("malformed JSON is a 400 on every mutation", async () => {
		for (const [h, r, p] of [
			[Root.POST, req("POST", "", "{oops"), {}],
			[One.PUT, req("PUT", "/r1", "{oops"), { ruleId: "r1" }],
			[Allow.POST, req("POST", "/allow-list", "{oops"), {}],
			[Act.POST, req("POST", "/actions/a1", "{oops"), { actionId: "a1" }],
			[Settings.PUT, req("PUT", "/settings", "{oops"), {}],
		] as [unknown, Request, Record<string, string>][]) {
			expect((await call(h, r, p)).status).toBe(400);
		}
	});

	it("invalid fields and identifiers are 400s", async () => {
		expect((await call(Root.POST, req("POST", "", { ...RULE, blockTtlMinutes: 0 }))).status).toBe(400);
		expect((await call(Root.POST, req("POST", "", { ...RULE, groupBy: "asn" }))).status).toBe(400);
		expect((await call(One.PUT, req("PUT", "/x", RULE), { ruleId: "../etc" })).status).toBe(400);
		expect((await call(Allow.POST, req("POST", "/allow-list", { value: "not an address" }))).status).toBe(400);
		expect((await call(Allow.DELETE, req("DELETE", "/allow-list?id=%3Cx%3E"))).status).toBe(400);
		expect((await call(Act.POST, req("POST", "/actions/a1", { op: "explode" }), { actionId: "a1" })).status).toBe(400);
		expect((await call(Settings.PUT, req("PUT", "/settings", { aiAutoBlock: true, aiThreshold: 0.2 }))).status).toBe(400);
		expect(mockDb.responseRule.rows).toHaveLength(0);
	});
});

describe("rules, allow list and activity", () => {
	it("creates a rule in monitor mode, lists it and audits it", async () => {
		const res = await call(Root.POST, req("POST", "", RULE));
		expect(res.status).toBe(201);
		expect(await res.json()).toMatchObject({ mode: "monitor", blockTtlMinutes: 60 });
		expect(mockDb.responseRule.rows[0]).toMatchObject({ databaseConfigId: "db_a", organisationId: "org_a", projectId: "proj_a", createdByUserId: "user_admin" });
		const view = await (await call(Root.GET, req("GET"))).json();
		expect(view.rules).toHaveLength(1);
		expect(view.settings).toMatchObject({ aiAutoBlock: false, aiThreshold: 0.9 });
		expect(audited()).toContain("response_rule.create");
	});

	it("approval of the caller's own address is refused", async () => {
		const a = await mockDb.responseAction.create({ data: { databaseConfigId: "db_a", targetKind: "client_ip", target: "203.0.113.7", intended: "block", ttlMinutes: 60, outcome: "pending_approval" } });
		const res = await call(Act.POST, req("POST", `/actions/${a.id}`, { op: "approve" }, { "x-forwarded-for": "203.0.113.7" }), { actionId: a.id });
		expect(res.status).toBe(409);
		expect((await res.json()).reason).toBe("caller_address");
		expect(mockDb.responseAction.rows[0].outcome).toBe("pending_approval");
	});

	it("masks client addresses for people who may not block one", async () => {
		await mockDb.responseAction.create({ data: { databaseConfigId: "db_a", targetKind: "client_ip", target: "203.0.113.7", outcome: "monitored", summary: {} } });
		await mockDb.responseAllowEntry.create({ data: { databaseConfigId: "db_a", value: "198.51.100.4" } });
		mockPermissions.allows.mockReturnValue(false);
		const view = await (await call(Root.GET, req("GET"))).json();
		expect(view.canManage).toBe(false);
		expect(view.actions[0].target).toBe("203.0.113.0/24");
		expect(view.allowList[0].value).toBe("198.51.100.0/24");
		expect(view.callerAddress).toBeNull();
	});

	it("adds and removes allow-list entries, audited", async () => {
		const res = await call(Allow.POST, req("POST", "/allow-list", { value: "203.0.113.0/24", note: "office" }));
		expect(res.status).toBe(201);
		const { id } = await res.json();
		expect((await call(Allow.DELETE, req("DELETE", `/allow-list?id=${id}`))).status).toBe(200);
		expect(audited()).toEqual(expect.arrayContaining(["response_rule.allow_list.add", "response_rule.allow_list.remove"]));
	});
});

describe("one rules engine", () => {
	beforeEach(() => {
		delete process.env.SHIELD360_THRESHOLD_RULES_SOURCE;
	});
	afterAll(() => {
		delete process.env.SHIELD360_THRESHOLD_RULES_SOURCE;
	});

	it("rule writes are 409 managed_by_rules_engine, behind the same permission, and change nothing", async () => {
		const row = await mockDb.responseRule.create({ data: { ...RULE, ...{ databaseConfigId: "db_a", projectId: "proj_a", organisationId: "org_a" }, mode: "monitor", windowSeconds: 60, blockTtlMinutes: 60, cooldownMinutes: 15, enabled: true, requireApproval: false, filter: [] } });
		for (const [h, r, p] of [
			[Root.POST, req("POST", "", RULE), {}],
			[One.PUT, req("PUT", `/${row.id}`, RULE), { ruleId: row.id }],
			[One.DELETE, req("DELETE", `/${row.id}`), { ruleId: row.id }],
		] as [unknown, Request, Record<string, string>][]) {
			requireRouteAccess.mockClear();
			const res = await call(h, r, p);
			expect(requireRouteAccess).toHaveBeenCalledWith("collector.manage", expect.anything());
			expect(res.status).toBe(409);
			expect(await res.json()).toMatchObject({ code: "managed_by_rules_engine", api: "/api/security/rules", rulesPath: "/security/rules" });
		}
		expect(mockDb.responseRule.rows).toHaveLength(1);
		expect(mockDb.responseRule.rows[0]).toMatchObject({ name: "Scanners", enabled: true });
		// A refusal of the permission still comes first.
		requireRouteAccess.mockResolvedValue(Response.json({ err: "no" }, { status: 403 }));
		expect((await call(Root.POST, req("POST", "", RULE))).status).toBe(403);
	});

	it("the read moves the old rules into the rule set and lists them in the old shape, ids kept", async () => {
		const row = await mockDb.responseRule.create({ data: { ...RULE, databaseConfigId: "db_a", projectId: "proj_a", organisationId: "org_a", mode: "enforce", windowSeconds: 120, blockTtlMinutes: 30, cooldownMinutes: 5, enabled: true, requireApproval: true, filter: [] } });
		await mockDb.responseAction.create({ data: { databaseConfigId: "db_a", ruleId: row.id, targetKind: "client_ip", target: "203.0.113.9", outcome: "blocked", createdAt: new Date("2026-11-20T10:00:00Z") } });
		const body = await (await call(Root.GET, req("GET"))).json();
		expect(body.rules).toEqual([
			expect.objectContaining({ id: row.id, name: "Scanners", trigger: "path_scan", groupBy: "client_ip", threshold: 30, windowSeconds: 120, action: "block", mode: "enforce", blockTtlMinutes: 30, cooldownMinutes: 5, requireApproval: true, lastFiredAt: "2026-11-20T10:00:00.000Z" }),
		]);
		expect(mockDb.securityRuleSetVersion.rows).toHaveLength(1);
		expect(mockDb.securityRuleSetVersion.rows[0]).toMatchObject({ change: "imported", source: "import", hasThreshold: true });
		expect(mockDb.responseRule.rows[0].importedAt).toBeInstanceOf(Date);
		// Read again: nothing more is moved.
		await call(Root.GET, req("GET"));
		expect(mockDb.securityRuleSetVersion.rows).toHaveLength(1);
	});

	it("allow list and activity actions keep working", async () => {
		expect((await call(Allow.POST, req("POST", "/allow-list", { value: "203.0.113.7" }))).status).toBeLessThan(300);
		const action = await mockDb.responseAction.create({ data: { databaseConfigId: "db_a", targetKind: "client_ip", target: "203.0.113.9", outcome: "blocked", expiresAt: new Date(Date.now() + 60_000) } });
		const res = await call(Act.POST, req("POST", `/actions/${action.id}`, { op: "undo" }), { actionId: action.id });
		expect(res.status).toBe(200);
		expect(mockDb.responseAction.rows.find((a: any) => a.id === action.id).outcome).toBe("undone");
	});
});
