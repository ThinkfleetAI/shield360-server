/**
 * @jest-environment node
 *
 * SHIELD: AI Defense routes (app/api/ai-defense).
 *
 *   - Who may change thresholds: collector.manage on the organization role;
 *     a change that lets automatic containment act on agents (or act harder)
 *     also needs the kill switch's permission. An Auditor never may.
 *   - Containment of agents (approve, release, contain, mark normal) needs
 *     agent_authorization.manage, as the kill switch does, and stays in the
 *     caller's environment.
 *   - Containing an attacker needs collector.manage; another organization's
 *     environment is refused. "Block this chain" fans out through block
 *     everywhere as the person, only with collector.manage in the
 *     environment's project (as every other blockEverywhere caller).
 *   - Agent scores are hidden from a role without agent authorization's read.
 *   - Malformed JSON and invalid fields are 400s; changes are audited.
 */
const { model } = require("../../../fixtures/alerts-db.js");

const mockDb: Record<string, any> = {};
function resetDb() {
	for (const name of ["aiDefenseSettings", "agentRogueScore", "agentContainment", "attackChain", "responseAction", "responseAllowEntry", "edgeSettings", "agentIdentity", "raspSetting", "agentAuthorizationProfile", "agentGrant", "dataAuthorization", "auditEvent", "agentAuthorizationDecision"]) {
		mockDb[name] = model(name, { defaults: () => ({ createdAt: new Date(), updatedAt: new Date() }), unique: name === "aiDefenseSettings" ? [["organisationId"]] : name === "agentRogueScore" ? [["databaseConfigId", "agentId"]] : [] });
	}
	mockDb.auditEvent.findMany = async () => [];
	mockDb.agentAuthorizationDecision.groupBy = async () => [];
	mockDb.databaseConfig = {
		findUnique: async ({ where }: any) => ({ db_a: { id: "db_a", projectId: "proj_a", project: { organisationId: "org_a" } }, db_b: { id: "db_b", projectId: "proj_b", project: { organisationId: "org_b" } } })[where.id as string] ?? null,
	};
	mockDb.databaseConfig.findMany = async ({ where }: any) => [{ id: "db_a", name: "production", projectId: "proj_a" }, { id: "db_b", name: "other", projectId: "proj_b" }].filter((c) => where.projectId.in.includes(c.projectId) && (!where.id || where.id.in.includes(c.id)));
	mockDb.project = { findMany: async ({ where }: any) => [{ id: "proj_a", name: "Shop", organisationId: "org_a" }, { id: "proj_b", name: "Other", organisationId: "org_b" }].filter((p) => p.organisationId === where.organisationId && (!where.id || p.id === where.id)) };
	mockDb.blockAction = model("blockAction", { defaults: () => ({ undoneAt: null, databaseConfigIds: [], createdAt: new Date() }) });
	mockDb.$transaction = async (fn: (tx: unknown) => unknown) => fn(mockDb);
	mockDb.$executeRaw = async () => 0;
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
jest.mock("@/lib/rbac/current", () => ({
	withCurrentOrganisationPermission: (access: string, handler: (r: Request, c: unknown) => Promise<Response>) => async (r: Request, c: unknown) => {
		const denied = await requireRouteAccess(access, r);
		return denied ?? handler(r, c);
	},
}));
const recordAuditEvent = jest.fn(async () => undefined);
jest.mock("@/lib/audit/route", () => ({ withAudit: (h: unknown) => h, recordAuditEvent: (...a: unknown[]) => (recordAuditEvent as any)(...a) }));
jest.mock("@/lib/audit/record", () => ({ writeAuditEvent: jest.fn(async () => undefined) }));
jest.mock("@/lib/alerts/emit", () => ({ emitAlertEvent: jest.fn(async () => undefined) }));
jest.mock("@/lib/licensing/enforcement", () => ({ withLicensedChange: (h: unknown) => h }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: async () => null }));
jest.mock("@/lib/platform/collector/session", () => ({ requireCollectorSession: jest.fn() }));
jest.mock("@/lib/platform/response-rules/delivery-cache", () => ({ invalidateDelivery: jest.fn() }));
jest.mock("@/lib/security/playbooks/hook", () => ({ playbooksOnResponseAction: jest.fn(async () => undefined) }));
const mockCtx = jest.fn();
jest.mock("@/lib/platform/agent-authorization/route-context", () => ({ authzRouteContext: (...a: unknown[]) => mockCtx(...a) }));
let principal: any;
let projectGrants: Map<string, Set<string>>;
const mockBlockEverywhere = jest.fn();
jest.mock("@/lib/platform/blocking/service", () => ({ blockEverywhere: (...a: unknown[]) => mockBlockEverywhere(...a) }));
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	grantsInProjects: jest.fn(async () => projectGrants),
	currentPrincipal: jest.fn(async () => principal),
	principalForBoundConfig: jest.fn(async () => principal),
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import * as Overview from "@/app/api/ai-defense/route";
import * as Settings from "@/app/api/ai-defense/settings/route";
import * as Containment from "@/app/api/ai-defense/containments/[containmentId]/route";
import * as Scores from "@/app/api/ai-defense/scores/[agentId]/route";
import * as Chains from "@/app/api/ai-defense/chains/[chainId]/route";
import { requireCollectorSession } from "@/lib/platform/collector/session";

type Handler = (r: Request, c: unknown) => Promise<Response>;
const req = (method: string, body?: unknown) => new Request("https://app.shield360.ai/api/ai-defense", { method, headers: { "content-type": "application/json" }, ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }) });
const call = (h: unknown, r: Request, params: Record<string, string> = {}) => (h as Handler)(r, { params });
const admin = () => ({ userId: "user_admin", organisationId: "org_a", permissions: new Set(["*"]) });
const ctx = (over: Record<string, unknown> = {}) => ({ tenantId: "db_a", userId: "user_admin", canManage: true, canReview: true, canApprove: true, auditor: false, ...over });

beforeEach(() => {
	resetDb();
	jest.clearAllMocks();
	principal = admin();
	projectGrants = new Map([["proj_a", new Set(["*"])]]);
	mockBlockEverywhere.mockResolvedValue({ id: "blk_1" });
	requireRouteAccess.mockResolvedValue(null);
	mockCtx.mockResolvedValue(ctx());
	(requireCollectorSession as jest.Mock).mockResolvedValue([null, { userId: "user_admin", databaseConfigId: "db_a" }]);
});

describe("settings: who may change thresholds", () => {
	it("reads with collector.read and changes with collector.manage, organization-wide", async () => {
		await call(Settings.GET, req("GET"));
		expect(requireRouteAccess).toHaveBeenLastCalledWith("collector.read", expect.anything(), { organisationWide: true });
		await call(Settings.PUT, req("PUT", { chainMode: "approve" }));
		expect(requireRouteAccess).toHaveBeenLastCalledWith("collector.manage", expect.anything(), { organisationWide: true });
	});

	it("a refusal changes nothing", async () => {
		requireRouteAccess.mockResolvedValue(Response.json({ err: "no" }, { status: 403 }));
		expect((await call(Settings.PUT, req("PUT", { chainMode: "auto" }))).status).toBe(403);
		expect(mockDb.aiDefenseSettings.rows).toHaveLength(0);
	});

	it("malformed JSON and invalid fields are 400s", async () => {
		expect((await call(Settings.PUT, req("PUT", "{nope"))).status).toBe(400);
		const bad = await call(Settings.PUT, req("PUT", { agentThreshold: 3 }));
		expect(bad.status).toBe(400);
		expect((await bad.json()).field).toBe("agentThreshold");
	});

	it("letting containment act on agents needs the kill switch's permission", async () => {
		principal = { userId: "user_ops", organisationId: "org_a", permissions: new Set(["collector.manage", "collector.read"]) };
		expect((await call(Settings.PUT, req("PUT", { agentMode: "auto" }))).status).toBe(403);
		expect((await call(Settings.PUT, req("PUT", { agentMode: "approve" }))).status).toBe(403);
		expect(mockDb.aiDefenseSettings.rows).toHaveLength(0);
		// Attackers only, or agents back to monitor: collector.manage is enough.
		expect((await call(Settings.PUT, req("PUT", { chainMode: "auto", chainThreshold: 0.9 }))).status).toBe(200);
	});

	it("an Auditor never may, even with every permission", async () => {
		principal = { ...admin(), auditor: { id: "x" } };
		expect((await call(Settings.PUT, req("PUT", { agentMode: "auto" }))).status).toBe(403);
	});

	it("someone who may pull kill switches may, and it is audited with the saver recorded", async () => {
		principal = { userId: "user_sec", organisationId: "org_a", permissions: new Set(["collector.manage", "agent_authorization.manage"]) };
		const res = await call(Settings.PUT, req("PUT", { agentMode: "auto", agentThreshold: 75 }));
		expect(res.status).toBe(200);
		expect(mockDb.aiDefenseSettings.rows[0]).toMatchObject({ organisationId: "org_a", agentMode: "auto", agentThreshold: 75, updatedByUserId: "user_sec" });
		expect(recordAuditEvent).toHaveBeenCalledWith(expect.objectContaining({ action: "ai_defense.settings.update" }));
	});
});

describe("agent containment needs the kill switch's permission", () => {
	const seed = async () => {
		await mockDb.agentContainment.create({ data: { id: "c1", organisationId: "org_a", projectId: "proj_a", databaseConfigId: "db_a", agentId: "a1", agentName: "bot", status: "pending_approval", mode: "approve", score: 90, threshold: 80, factors: [], suspendedGrants: [], suspendedData: [], detectedAt: new Date() } });
		await mockDb.agentRogueScore.create({ data: { databaseConfigId: "db_a", agentId: "a1", agentName: "bot", score: 90, level: "critical", factors: [], computedAt: new Date(), windowStart: new Date(), baseline: null } });
	};

	it("both routes are guarded by agent_authorization.manage in the current environment", async () => {
		await seed();
		await call(Containment.POST, req("POST", { op: "approve" }), { containmentId: "c1" });
		expect(requireRouteAccess).toHaveBeenLastCalledWith("agent_authorization.manage", expect.anything(), { requireDbConfig: true });
		await call(Scores.POST, req("POST", { op: "mark_normal" }), { agentId: "a1" });
		expect(requireRouteAccess).toHaveBeenLastCalledWith("agent_authorization.manage", expect.anything(), { requireDbConfig: true });
	});

	it("refused without it (an Auditor included), and nothing changes", async () => {
		await seed();
		requireRouteAccess.mockResolvedValue(Response.json({ err: "no" }, { status: 403 }));
		expect((await call(Containment.POST, req("POST", { op: "approve" }), { containmentId: "c1" })).status).toBe(403);
		requireRouteAccess.mockResolvedValue(null);
		mockCtx.mockResolvedValue(ctx({ canManage: false, auditor: true }));
		expect((await call(Containment.POST, req("POST", { op: "approve" }), { containmentId: "c1" })).status).toBe(403);
		expect((await call(Scores.POST, req("POST", { op: "contain" }), { agentId: "a1" })).status).toBe(403);
		expect(mockDb.agentContainment.rows[0].status).toBe("pending_approval");
	});

	it("approve contains with the approver's authority; another environment's id is not found", async () => {
		await seed();
		mockCtx.mockResolvedValue(ctx({ tenantId: "db_b" }));
		expect((await call(Containment.POST, req("POST", { op: "approve" }), { containmentId: "c1" })).status).toBe(404);
		mockCtx.mockResolvedValue(ctx());
		expect((await call(Containment.POST, req("POST", { op: "approve" }), { containmentId: "c1" })).status).toBe(200);
		expect(mockDb.agentContainment.rows[0]).toMatchObject({ status: "contained", decidedBy: "person", decidedByUserId: "user_admin" });
		expect((await call(Containment.POST, req("POST", { op: "approve" }), { containmentId: "c1" })).status).toBe(409);
	});

	it("checks ids, JSON and ops", async () => {
		expect((await call(Containment.POST, req("POST", { op: "approve" }), { containmentId: "bad id" })).status).toBe(400);
		expect((await call(Containment.POST, req("POST", "{"), { containmentId: "c1" })).status).toBe(400);
		expect((await call(Containment.POST, req("POST", { op: "nuke" }), { containmentId: "c1" })).status).toBe(400);
		expect((await call(Scores.POST, req("POST", { op: "nuke" }), { agentId: "a1" })).status).toBe(400);
		expect((await call(Scores.POST, req("POST", { op: "mark_normal" }), { agentId: "nobody" })).status).toBe(404);
	});

	it("a person's contain suspends now and is undone by release", async () => {
		await mockDb.agentRogueScore.create({ data: { databaseConfigId: "db_a", agentId: "a2", agentName: "bot2", score: 70, level: "high", factors: [], computedAt: new Date(), windowStart: new Date(), baseline: null } });
		await mockDb.agentGrant.create({ data: { id: "g1", databaseConfigId: "db_a", agentId: "a2", expiresAt: null } });
		expect((await call(Scores.POST, req("POST", { op: "contain" }), { agentId: "a2" })).status).toBe(200);
		const row = mockDb.agentContainment.rows.find((r: any) => r.agentId === "a2");
		expect(row.status).toBe("contained");
		expect(mockDb.agentGrant.rows[0].expiresAt).not.toBeNull();
		expect((await call(Containment.POST, req("POST", { op: "release" }), { containmentId: row.id })).status).toBe(200);
		expect(mockDb.agentGrant.rows[0].expiresAt).toBeNull();
	});
});

describe("attack chains and the overview", () => {
	it("containing an attacker needs collector.manage and blocks through the response path", async () => {
		await mockDb.attackChain.create({ data: { id: "ch1", databaseConfigId: "db_a", actorKind: "client_ip", actor: "203.0.113.7", stage: "probing", likelihood: 0.9, breadth: 3, mutation: 2, firstSeen: new Date(Date.now() - 1000), lastSeen: new Date(), detectedAt: new Date() } });
		const res = await call(Chains.POST, req("POST", { op: "contain" }), { chainId: "ch1" });
		expect(requireRouteAccess).toHaveBeenLastCalledWith("collector.manage", expect.anything());
		expect(res.status).toBe(200);
		expect(mockDb.responseAction.rows[0]).toMatchObject({ target: "203.0.113.7", outcome: "blocked", decidedBy: "person", decidedByUserId: "user_admin" });
		expect((await call(Chains.POST, req("POST", { op: "contain" }), { chainId: "ch1" })).status).toBe(409);
	});

	it("Block this chain fans out everywhere as the person, with the same TTL, and is audited", async () => {
		await mockDb.attackChain.create({ data: { id: "ch1", databaseConfigId: "db_a", actorKind: "client_ip", actor: "203.0.113.7", stage: "probing", likelihood: 0.9, breadth: 3, mutation: 2, firstSeen: new Date(Date.now() - 1000), lastSeen: new Date(), detectedAt: new Date() } });
		const res = await call(Chains.POST, req("POST", { op: "contain" }), { chainId: "ch1" });
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body).toMatchObject({ ok: true, blockId: "blk_1" });
		const action = mockDb.responseAction.rows[0];
		expect(mockBlockEverywhere).toHaveBeenCalledTimes(1);
		const input = mockBlockEverywhere.mock.calls[0][0];
		expect(input).toMatchObject({ organisationId: "org_a", userId: "user_admin", origin: "containment", request: { actor: { kind: "ip", value: "203.0.113.7" }, action: "block", scope: { kind: "environment" }, ttlMinutes: action.ttlMinutes, paths: [] } });
		expect(input.environments.map((e: { databaseConfigId: string }) => e.databaseConfigId)).toEqual(["db_a"]);
		expect(recordAuditEvent).toHaveBeenCalledWith(expect.objectContaining({ action: "ai_defense.chain.contain", metadata: expect.objectContaining({ blockId: "blk_1" }) }));
	});

	it("without collector.manage in the environment's project, nothing is blocked anywhere", async () => {
		await mockDb.attackChain.create({ data: { id: "ch1", databaseConfigId: "db_a", actorKind: "client_ip", actor: "203.0.113.7", stage: "probing", likelihood: 0.9, firstSeen: new Date(), lastSeen: new Date(), detectedAt: new Date() } });
		principal = { userId: "user_ops", organisationId: "org_a", projectId: "proj_a", permissions: new Set(["collector.read"]) };
		projectGrants = new Map([["proj_a", new Set(["collector.read"])]]);
		const res = await call(Chains.POST, req("POST", { op: "contain" }), { chainId: "ch1" });
		expect(res.status).toBe(403);
		expect((await res.json()).reason).toBe("forbidden");
		expect(mockDb.responseAction.rows).toHaveLength(0);
		expect(mockBlockEverywhere).not.toHaveBeenCalled();
	});

	it("a principal of another organization is refused before anything is written", async () => {
		await mockDb.attackChain.create({ data: { id: "ch1", databaseConfigId: "db_a", actorKind: "client_ip", actor: "203.0.113.7", stage: "probing", likelihood: 0.9, firstSeen: new Date(), lastSeen: new Date(), detectedAt: new Date() } });
		principal = { userId: "user_x", organisationId: "org_b", permissions: new Set(["*"]) };
		expect((await call(Chains.POST, req("POST", { op: "contain" }), { chainId: "ch1" })).status).toBe(403);
		expect(mockDb.responseAction.rows).toHaveLength(0);
		expect(mockBlockEverywhere).not.toHaveBeenCalled();
	});

	it("a block already in force for the address is not doubled; the Edge record still stands", async () => {
		await mockDb.attackChain.create({ data: { id: "ch1", databaseConfigId: "db_a", actorKind: "client_ip", actor: "203.0.113.7", stage: "probing", likelihood: 0.9, firstSeen: new Date(), lastSeen: new Date(), detectedAt: new Date() } });
		mockDb.blockAction.rows.push({ id: "blk_old", organisationId: "org_a", actorKind: "ip", actorValue: "203.0.113.7", databaseConfigIds: ["db_a"], undoneAt: null, expiresAt: new Date(Date.now() + 600_000) });
		const res = await call(Chains.POST, req("POST", { op: "contain" }), { chainId: "ch1" });
		expect(res.status).toBe(200);
		expect((await res.json()).blockId).toBeNull();
		expect(mockBlockEverywhere).not.toHaveBeenCalled();
		expect(mockDb.responseAction.rows).toHaveLength(1);
	});

	it("refuses another organization's environment and a private address", async () => {
		await mockDb.attackChain.create({ data: { id: "ch2", databaseConfigId: "db_a", actorKind: "client_ip", actor: "10.1.2.3", stage: "probing", likelihood: 0.9, firstSeen: new Date(), lastSeen: new Date(), detectedAt: new Date() } });
		expect((await call(Chains.POST, req("POST", { op: "contain" }), { chainId: "ch2" })).status).toBe(409);
		(requireCollectorSession as jest.Mock).mockResolvedValue([null, { userId: "user_admin", databaseConfigId: "db_b" }]);
		expect((await call(Chains.POST, req("POST", { op: "contain" }), { chainId: "ch2" })).status).toBe(403);
		expect(mockDb.responseAction.rows).toHaveLength(0);
	});

	it("the overview needs collector.read and hides agents from a role without agent authorization's read", async () => {
		await mockDb.agentRogueScore.create({ data: { databaseConfigId: "db_a", agentId: "a1", agentName: "bot", score: 90, level: "critical", factors: [], computedAt: new Date(), windowStart: new Date() } });
		principal = { userId: "u", organisationId: "org_a", permissions: new Set(["collector.read"]) };
		const res = await call(Overview.GET, req("GET"));
		expect(requireRouteAccess.mock.calls.at(-1)?.[0]).toBe("collector.read");
		const body = await res.json();
		expect(body.canSeeAgents).toBe(false);
		expect(body.scores).toEqual([]);
		expect(body.canManage).toBe(false);
		expect(body.canContain).toBe(false);
		expect(body.settings.agentMode).toBe("monitor");
		expect(body.gaps).toEqual(expect.arrayContaining(["no_gateway", "no_edge", "no_traps"]));
		principal = admin();
		const full = await (await call(Overview.GET, req("GET"))).json();
		expect(full.scores.map((s: any) => s.agentId)).toEqual(["a1"]);
	});
});
