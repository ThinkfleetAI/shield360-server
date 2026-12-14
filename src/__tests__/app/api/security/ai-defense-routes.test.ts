/**
 * @jest-environment node
 *
 * SHIELD: AI Defense command center routes (app/api/security/ai-defense).
 *
 *   - The read needs the runtime-protection view permission; a refusal stops
 *     the request before anything is read.
 *   - The environment is the session's; one from another organization is
 *     refused.
 *   - Each panel follows its own permission: a part the role does not reach
 *     is "denied" (no data in the answer), and a panel asked for by name that
 *     the role does not reach is refused with 403. An unknown panel is 400.
 *   - Masked client targets for callers who may not see addresses.
 *   - Many viewers of one environment share one set of reads.
 *   - The drill-down needs agent_authorization.read, validates its input, and
 *     never finds an actor of another environment.
 */

type Rows = Record<string, any[]>;
let mockRows: Rows = {};
const mockCalls: string[] = [];

function mockModel(name: string) {
	const rows = () => mockRows[name] ?? [];
	const match = (row: any, where: any = {}) =>
		Object.entries(where).every(([k, v]: [string, any]) => {
			if (v && typeof v === "object" && !(v instanceof Date) && !Array.isArray(v)) {
				if ("in" in v) return v.in.includes(row[k]);
				if ("gte" in v) return row[k] >= v.gte;
				if ("gt" in v) return row[k] > v.gt;
				if ("not" in v) return row[k] !== v.not;
				return true;
			}
			return row[k] === v;
		});
	return {
		findMany: jest.fn(async ({ where, take }: any = {}) => {
			mockCalls.push(`${name}.findMany`);
			return rows()
				.filter((r) => match(r, where))
				.slice(0, take ?? 1000);
		}),
		findFirst: jest.fn(async ({ where }: any = {}) => rows().find((r) => match(r, where)) ?? null),
		findUnique: jest.fn(async ({ where }: any = {}) => rows().find((r) => match(r, where)) ?? null),
		count: jest.fn(async ({ where }: any = {}) => rows().filter((r) => match(r, where)).length),
		groupBy: jest.fn(async () => []),
	};
}

const mockDb: Record<string, any> = {};
function resetDb() {
	for (const name of [
		"agentIdentity",
		"agentAuthorizationProfile",
		"gatewayAction",
		"agentAuthorizationDecision",
		"gatewayProtectSettings",
		"gatewayApproval",
		"responseAction",
		"inboundAgentDecision",
		"securityCase",
		"edgeInstance",
		"raspSetting",
		"raspEnvironmentDefaults",
		"agentKillRecord",
	])
		mockDb[name] = mockModel(name);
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
jest.mock("@/lib/audit/route", () => ({ withAccessLog: (_a: string, h: unknown) => h }));
jest.mock("@/lib/platform/collector/session", () => ({ requireCollectorSession: jest.fn() }));
const principal = { userId: "user_a", organisationId: "org_a", permissions: ["*"] };
const mockPermissions = { currentPrincipal: jest.fn(async () => principal), allows: jest.fn((_g: unknown, _key: string) => true) };
jest.mock("@/lib/rbac/permissions", () => ({
	currentPrincipal: (...a: unknown[]) => (mockPermissions.currentPrincipal as any)(...a),
	allows: (...a: unknown[]) => (mockPermissions.allows as any)(...a),
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
const mockCollector = jest.fn(async (..._a: unknown[]) => ({ data: [] as unknown[] }));
const mockTraces = jest.fn(async (..._a: unknown[]) => ({ data: [] as unknown[] }));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: (...a: unknown[]) => mockCollector(...a), dataCollector: jest.fn(async () => ({ data: [] })) }));
jest.mock("@/lib/platform/traces/clickhouse-read", () => ({ traceReadScope: jest.fn(async () => ({ table: "otel_traces", where: "1 = 1" })), queryScopedTracesSql: (...a: unknown[]) => mockTraces(...a) }));

import * as Root from "@/app/api/security/ai-defense/route";
import * as Actor from "@/app/api/security/ai-defense/actor/route";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { clearCommandCenterCache } from "@/lib/platform/command-center/cache";
import type { AidSnapshot } from "@/lib/platform/ai-defense/shared";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const BASE = "https://app.shield360.ai/api/security/ai-defense";
type Handler = (r: Request, c: unknown) => Promise<Response>;
const get = (h: unknown, path = "") => (h as Handler)(new Request(`${BASE}${path}`), { params: {} });
const holds = (keys: string[]) => mockPermissions.allows.mockImplementation((_g: unknown, key: string) => keys.includes(key));
const ALL_READ = ["compliance.dataprotection.view", "agent_authorization.read", "collector.read", "agent_access.read", "cases.read"];

beforeEach(() => {
	mockRows = {};
	mockCalls.length = 0;
	resetDb();
	clearCommandCenterCache();
	jest.clearAllMocks();
	requireRouteAccess.mockResolvedValue(null);
	mockPermissions.currentPrincipal.mockResolvedValue(principal);
	mockPermissions.allows.mockImplementation(() => true);
	mocked(requireCollectorSession).mockResolvedValue([null, { userId: "user_a", databaseConfigId: "db_a" }]);
});

describe("GET /api/security/ai-defense", () => {
	it("refuses a caller holding neither entry key, and reads nothing", async () => {
		requireRouteAccess.mockImplementation(async () => Response.json({ err: "no" }, { status: 403 }));
		const res = await get(Root.GET);
		expect(res.status).toBe(403);
		expect(requireRouteAccess.mock.calls.map((c) => c[0])).toEqual(["compliance.dataprotection.view", "agent_authorization.read"]);
		expect(mockTraces).not.toHaveBeenCalled();
		expect(mockCollector).not.toHaveBeenCalled();
		expect(mockCalls).toEqual([]);
	});

	it("refuses an environment of another organization", async () => {
		mocked(requireCollectorSession).mockResolvedValue([null, { userId: "user_a", databaseConfigId: "db_b" }]);
		const res = await get(Root.GET);
		expect(res.status).toBe(403);
		expect(mockTraces).not.toHaveBeenCalled();
	});

	it("rejects an unknown panel with 400", async () => {
		const res = await get(Root.GET, "?panels=attackers,secrets");
		expect(res.status).toBe(400);
	});

	it("refuses a panel asked for by name that the role does not reach", async () => {
		holds(["compliance.dataprotection.view"]);
		expect((await get(Root.GET, "?panels=roster")).status).toBe(403);
		expect((await get(Root.GET, "?panels=incidents")).status).toBe(403);
		expect((await get(Root.GET, "?panels=attackers")).status).toBe(200);
	});

	it("hides each part the role does not reach, with no data in the answer", async () => {
		mockRows.agentIdentity = [{ id: "ag_1", name: "billing-bot", databaseConfigId: "db_a", lastUsedAt: null, createdAt: new Date() }];
		mockRows.securityCase = [{ id: "c1", title: "Probe", severity: "high", status: "new", databaseConfigId: "db_a", createdAt: new Date() }];
		holds(["compliance.dataprotection.view"]);
		const body = (await (await get(Root.GET)).json()) as { data: AidSnapshot };
		expect(body.data.roster).toEqual({ state: "denied" });
		expect(body.data.incidents).toEqual({ state: "denied" });
		expect(body.data.strip.agentsContained).toBeNull();
		expect(body.data.strip.spendAtRisk).toBeNull();
		expect(body.data.strip.activeIncidents).toBeNull();
		expect(JSON.stringify(body.data)).not.toContain("billing-bot");
		expect(JSON.stringify(body.data)).not.toContain("Probe");
		expect(body.data.attackers.state).toBe("ok");
		expect(body.data.can).toEqual({ act: false, decideApprovals: false, killSwitch: false, decideRasp: false });
		// The queue shows only RASP decisions; the other flows are named as hidden.
		expect(body.data.queue.state === "ok" && body.data.queue.data.reach).toEqual({ responseRules: false, gatewayApprovals: false, rasp: true, killSwitch: false });
	});

	it("shows the roster and its kill switch state to agent readers", async () => {
		mockRows.agentIdentity = [{ id: "ag_1", name: "billing-bot", databaseConfigId: "db_a", lastUsedAt: null, createdAt: new Date() }];
		mockRows.agentAuthorizationProfile = [{ agentId: "ag_1", databaseConfigId: "db_a", killedAt: new Date(), killReason: "loop", killedByUserId: "shield360:auto-stop", agent: { name: "billing-bot" } }];
		holds(ALL_READ);
		const body = (await (await get(Root.GET)).json()) as { data: AidSnapshot };
		expect(body.data.roster.state).toBe("ok");
		expect(body.data.strip.agentsContained).toBe(1);
		const queue = body.data.queue.state === "ok" ? body.data.queue.data.items : [];
		expect(queue).toEqual([expect.objectContaining({ kind: "killed_agent", agentId: "ag_1", reason: "loop" })]);
		expect(body.data.attention.map((a) => a.id)).toContain("killed");
	});

	it("masks a pending response-rule target for callers who may not see addresses", async () => {
		mockRows.responseAction = [
			{ id: "ra_1", databaseConfigId: "db_a", outcome: "pending_approval", targetKind: "client_ip", target: "203.0.113.77", ruleId: "r1", ruleName: "Burst", trigger: "rate", observed: 1, threshold: 1, windowSeconds: 60, summary: {}, intended: "block", mode: "enforce", reason: null, decidedBy: "rule", aiVerdict: null, expiresAt: null, undoneAt: null, createdAt: new Date() },
		];
		holds(ALL_READ);
		const body = (await (await get(Root.GET)).json()) as { data: AidSnapshot };
		const text = JSON.stringify(body.data.queue);
		expect(text).not.toContain("203.0.113.77");
		expect(text).toContain("203.0.113.0/24");
	});

	it("shares one set of reads between viewers of the environment", async () => {
		await get(Root.GET);
		const traces = mockTraces.mock.calls.length;
		const collector = mockCollector.mock.calls.length;
		// Four traffic reads, where attacks were caught (protection triangle), and Edge's honeypot hits.
		expect(traces).toBe(6);
		expect(collector).toBe(1);
		await get(Root.GET);
		await get(Root.GET);
		expect(mockTraces.mock.calls.length).toBe(traces);
		expect(mockCollector.mock.calls.length).toBe(collector);
	});
});

describe("agents-only view (agent_authorization.read without the runtime-protection view)", () => {
	const agentsOnly = () => {
		requireRouteAccess.mockImplementation(async (key: string) => (key === "agent_authorization.read" ? null : Response.json({ err: "no" }, { status: 403 })));
		// Holds other read keys too: the agents-only view must not widen to them.
		holds(["agent_authorization.read", "agent_authorization.manage", "collector.read", "collector.manage", "agent_access.read", "agent_access.write", "cases.read", "policies.manage", "collector.enroll", "collector.policy"]);
	};
	beforeEach(() => {
		mockRows.agentIdentity = [{ id: "ag_1", name: "billing-bot", databaseConfigId: "db_a", lastUsedAt: null, createdAt: new Date() }];
		mockRows.agentAuthorizationProfile = [{ agentId: "ag_1", databaseConfigId: "db_a", killedAt: new Date(), killReason: "loop", killedByUserId: "u", agent: { name: "billing-bot" } }];
		mockRows.securityCase = [{ id: "c1", title: "Probe", severity: "high", status: "new", databaseConfigId: "db_a", createdAt: new Date() }];
		mockRows.gatewayApproval = [{ id: "ap_1", databaseConfigId: "db_a", agentId: "ag_1", agentName: "billing-bot", tool: "github.merge", status: "pending", createdAt: new Date(), expiresAt: new Date(Date.now() + 600_000) }];
		mockRows.responseAction = [{ id: "ra_1", databaseConfigId: "db_a", outcome: "pending_approval", targetKind: "client_ip", target: "203.0.113.77", ruleId: "r1", ruleName: "Burst", trigger: "rate", observed: 1, threshold: 1, windowSeconds: 60, summary: {}, intended: "block", mode: "enforce", reason: null, decidedBy: "rule", aiVerdict: null, expiresAt: null, undoneAt: null, createdAt: new Date() }];
		mockRows.edgeInstance = [{ databaseConfigId: "db_a", name: "edge-secret-name", health: "ok", lastHeartbeatAt: new Date() }];
		mockRows.raspSetting = [{ databaseConfigId: "db_a", app: "payments-api", enabled: true, killSwitch: false, mode: "monitor", followDefaults: false }];
	});

	it("returns Your AI and nothing else, and never reads ClickHouse", async () => {
		agentsOnly();
		const res = await get(Root.GET);
		expect(res.status).toBe(200);
		const { data } = (await res.json()) as { data: AidSnapshot };
		expect(data.scope).toBe("agents");
		expect(data.roster.state).toBe("ok");
		expect(data.attackers).toEqual({ state: "denied" });
		expect(data.incidents).toEqual({ state: "denied" });
		expect(data.status.edge).toBeNull();
		expect(data.status.rasp).toBeNull();
		expect(data.status.defend).toBeNull();
		expect(data.status.gateway).not.toBeNull();
		expect(data.setup).toEqual({ edge: null, rasp: null, gateway: true, defend: null });
		expect(data.strip.aiAttackersStopped).toBeNull();
		expect(data.strip.activeIncidents).toBeNull();
		expect(data.strip.agentsContained).toBe(1);
		const queue = data.queue.state === "ok" ? data.queue.data : null;
		expect(queue?.reach).toEqual({ responseRules: false, gatewayApprovals: false, rasp: false, killSwitch: true });
		expect(queue?.items.map((i) => i.kind)).toEqual(["killed_agent"]);
		expect(data.can).toEqual({ act: false, decideApprovals: false, killSwitch: true, decideRasp: false });
		const text = JSON.stringify(data);
		for (const hidden of ["Probe", "github.merge", "203.0.113", "Burst", "edge-secret-name", "payments-api"]) expect(text).not.toContain(hidden);
		for (const id of data.attention.map((a) => a.id)) expect(["killed", "over_budget", "near_budget", "refused", "protect_monitor", "unenrolled"]).toContain(id);
		expect(mockTraces).not.toHaveBeenCalled();
		expect(mockCollector).not.toHaveBeenCalled();
	});

	it("refuses every other panel by name", async () => {
		agentsOnly();
		expect((await get(Root.GET, "?panels=attackers")).status).toBe(403);
		expect((await get(Root.GET, "?panels=incidents")).status).toBe(403);
		expect((await get(Root.GET, "?panels=roster,attackers")).status).toBe(403);
		expect((await get(Root.GET, "?panels=roster")).status).toBe(200);
		expect((await get(Root.GET, "?panels=queue")).status).toBe(200);
	});

	it("opens an agent's drill-down but not an inbound operator's", async () => {
		agentsOnly();
		expect((await get(Actor.GET, "?kind=agent&id=ag_1")).status).toBe(200);
		mockRows.inboundAgentDecision = [{ databaseConfigId: "db_a", operatorId: "op_1", operatorName: "Acme", agentName: "x", status: "verified", decision: "allow", method: "GET", route: "/", checkedAt: new Date() }];
		expect((await get(Actor.GET, "?kind=inbound_operator&id=op_1")).status).toBe(403);
	});

	it("a caller with the runtime-protection view keeps the full view", async () => {
		holds(ALL_READ);
		const { data } = (await (await get(Root.GET)).json()) as { data: AidSnapshot };
		expect(data.scope).toBe("full");
		expect(data.attackers.state).toBe("ok");
		expect(data.status.edge).not.toBeNull();
	});
});

describe("GET /api/security/ai-defense/actor", () => {
	it("refuses a caller holding neither entry key", async () => {
		requireRouteAccess.mockImplementation(async () => Response.json({ err: "no" }, { status: 403 }));
		expect((await get(Actor.GET, "?kind=agent&id=ag_1")).status).toBe(403);
		expect(mockCalls).toEqual([]);
	});

	it("validates its input", async () => {
		expect((await get(Actor.GET, "?kind=person&id=ag_1")).status).toBe(400);
		expect((await get(Actor.GET, "?kind=agent&id=a%20b")).status).toBe(400);
		expect((await get(Actor.GET, "?kind=agent")).status).toBe(400);
	});

	it("needs agent_authorization.read", async () => {
		holds(["compliance.dataprotection.view"]);
		expect((await get(Actor.GET, "?kind=agent&id=ag_1")).status).toBe(403);
		expect(mockCalls).toEqual([]);
	});

	it("never finds an agent of another environment", async () => {
		mockRows.agentIdentity = [{ id: "ag_b", name: "other", databaseConfigId: "db_b" }];
		expect((await get(Actor.GET, "?kind=agent&id=ag_b")).status).toBe(404);
	});

	it("returns the agent's day, each event linking to a Security page", async () => {
		const now = new Date();
		mockRows.agentIdentity = [{ id: "ag_1", name: "billing-bot", databaseConfigId: "db_a" }];
		mockRows.agentKillRecord = [{ databaseConfigId: "db_a", agentId: "ag_1", action: "kill", trigger: "manual", createdAt: now }];
		mockRows.gatewayAction = [{ databaseConfigId: "db_a", agentId: "ag_1", tool: "github.delete_repo", action: "delete", status: "denied", createdAt: now }];
		const res = await get(Actor.GET, "?kind=agent&id=ag_1");
		expect(res.status).toBe(200);
		const { data } = await res.json();
		expect(data.name).toBe("billing-bot");
		expect(data.events.map((e: { kind: string }) => e.kind).sort()).toEqual(["gateway", "kill"]);
		for (const e of data.events) expect(e.href).toMatch(/^\/agent-(authorization|access)/);
		// SHIELD: security drill-down — a gateway call opens this agent and carries its raw record, never its arguments.
		const gateway = data.events.find((e: { kind: string }) => e.kind === "gateway");
		expect(gateway.href).toBe("/agent-authorization?agent=ag_1");
		expect(gateway.record).toMatchObject({ record: "gateway_action", tool: "github.delete_repo", action: "delete", status: "denied" });
	});
});
