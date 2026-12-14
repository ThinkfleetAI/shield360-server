/**
 * @jest-environment node
 *
 * SHIELD: AI Defense — automatic containment of external actors goes through
 * block everywhere (blocking/service.ts blockEverywhere), with the chain's
 * guardrails first: only a block or challenge in force (auto mode, or a
 * person's approval) fans out; monitor, approve-and-wait, the allow list,
 * protected addresses and the cap never do. Same address, action and TTL as
 * the Edge record; one block per address and environment while it lasts;
 * every fan-out audited.
 */
const { model } = require("../../../fixtures/alerts-db.js");

const mockDb: Record<string, any> = {};
function resetDb() {
	for (const name of ["attackChain", "responseAction", "aiDefenseRun", "agentIdentity"]) {
		mockDb[name] = model(name, { defaults: () => ({ createdAt: new Date(), updatedAt: new Date() }), unique: name === "attackChain" ? [["databaseConfigId", "actorKind", "actor"]] : [] });
	}
	mockDb.blockAction = model("blockAction", { defaults: () => ({ undoneAt: null, databaseConfigIds: [], createdAt: new Date(), updatedAt: new Date() }) });
	mockDb.databaseConfig = { findUnique: async ({ where }: any) => (where.id === "db_a" ? { id: "db_a", projectId: "proj_a", project: { organisationId: "org_a" } } : null) };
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
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/security/playbooks/hook", () => ({ playbooksOnResponseAction: jest.fn(async () => undefined) }));
jest.mock("@/lib/platform/response-rules/delivery-cache", () => ({ invalidateDelivery: jest.fn() }));
const mockBlockEverywhere = jest.fn();
jest.mock("@/lib/platform/blocking/service", () => ({ blockEverywhere: (...a: unknown[]) => mockBlockEverywhere(...a) }));
const mockEnvironmentsOf = jest.fn();
jest.mock("@/lib/platform/blocking/scope", () => ({ environmentsOf: (...a: unknown[]) => mockEnvironmentsOf(...a) }));

import { emptyState, type ChainState } from "@/lib/platform/rogue/chains/classify";
import { AI_DEFENSE_ACTOR, fanOutApprovedAction, fanOutChainBlock, type FanOutRequest, type RespondDeps } from "@/lib/platform/rogue/chains/respond";
import { processBatch, type EngineDeps } from "@/lib/platform/rogue/engine";
import { AID_DEFAULTS, type AiDefenseSettingsView } from "@/lib/platform/rogue/shared";

const NOW = new Date("2026-11-19T12:00:00Z");
const ENV = { organisationId: "org_a", projectId: "proj_a", databaseConfigId: "db_a" };
const settings = (over: Partial<AiDefenseSettingsView> = {}): AiDefenseSettingsView => ({ ...AID_DEFAULTS, exemptAgentIds: [], updatedAt: null, updatedByUserId: "u", ...over });
const attacker = (over: Partial<ChainState> = {}): ChainState => ({
	...emptyState(),
	requests: 120,
	notFound: 80,
	paths: Array.from({ length: 40 }, (_, i) => `/p${i}`),
	wafEvents: 12,
	wafRules: ["1", "2", "3", "4", "5", "6"],
	kinds: ["tool"],
	seconds: [1, 2, 3],
	firstMs: NOW.getTime() - 3000,
	lastMs: NOW.getTime(),
	...over,
});
const deps = (s: AiDefenseSettingsView, guard = { allow: [] as string[], protectedAddresses: new Set<string>() as ReadonlySet<string> }, fanOutResult: string | null | Error = "blk_1") => {
	const audits: { action: string; targetId: string; metadata: Record<string, unknown> }[] = [];
	const fanOuts: FanOutRequest[] = [];
	const respond: RespondDeps = {
		guard: async () => guard,
		emit: async () => undefined,
		audit: async (_o, action, targetId, metadata) => void audits.push({ action, targetId, metadata }),
		fanOut: async (r) => {
			fanOuts.push(r);
			if (fanOutResult instanceof Error) throw fanOutResult;
			return fanOutResult;
		},
	};
	const d: EngineDeps = {
		contain: { mayContain: async () => true, audit: async () => undefined, emit: async () => undefined, kill: async () => undefined },
		respond,
		readTraces: async () => [],
		settings: async () => s,
	};
	return { d, respond, audits, fanOuts };
};
const batch = (actors: Record<string, ChainState>, detectedMs = NOW.getTime() - 2000) => ({
	tenantId: "db_a",
	agents: new Map(),
	actors: new Map(Object.entries(actors).map(([k, state]) => [k, { state, detectedMs }])),
	unresolved: new Map(),
	trappedAgents: new Set<string>(),
	ingestSeen: false,
});

beforeEach(() => {
	resetDb();
	mockBlockEverywhere.mockReset();
	mockEnvironmentsOf.mockReset();
});

describe("automatic containment fans out through block everywhere", () => {
	it("auto: the Edge record and a block everywhere for the same address, action and TTL, audited", async () => {
		const { d, audits, fanOuts } = deps(settings({ chainMode: "auto" }));
		await processBatch(batch({ "203.0.113.7": attacker() }), d, NOW);
		const action = mockDb.responseAction.rows[0];
		expect(action.outcome).toBe("blocked");
		expect(fanOuts).toHaveLength(1);
		expect(fanOuts[0]).toMatchObject({ env: { databaseConfigId: "db_a", organisationId: "org_a" }, actor: "203.0.113.7", action: "block", ttlMinutes: action.ttlMinutes, now: NOW });
		expect(fanOuts[0].reason).toMatch(/AI Defense/);
		const audit = audits.find((a) => a.action === "ai_defense.chain.block_everywhere");
		expect(audit).toMatchObject({ targetId: action.id, metadata: { blockId: "blk_1", action: "block", decidedBy: "rule", databaseConfigId: "db_a" } });
	});

	it("auto with challenge fans out a challenge", async () => {
		const { d, fanOuts } = deps(settings({ chainMode: "auto", chainAction: "challenge" }));
		await processBatch(batch({ "203.0.113.7": attacker() }), d, NOW);
		expect(fanOuts[0].action).toBe("challenge");
	});

	it("monitor and approve-and-wait never fan out", async () => {
		for (const chainMode of ["monitor", "approve"] as const) {
			resetDb();
			const { d, fanOuts } = deps(settings({ chainMode }));
			await processBatch(batch({ "203.0.113.7": attacker() }), d, NOW);
			expect(fanOuts).toHaveLength(0);
		}
	});

	it("the allow list, protected addresses, verified crawlers and the cap never fan out", async () => {
		const guard = { allow: ["198.51.100.0/24"], protectedAddresses: new Set(["192.0.2.50"]) as ReadonlySet<string> };
		const { d, fanOuts } = deps(settings({ chainMode: "auto" }), guard);
		await processBatch(batch({ "10.0.0.5": attacker(), "198.51.100.9": attacker(), "192.0.2.50": attacker(), "192.0.2.60": attacker({ kinds: ["bot"] }) }), d, NOW);
		expect(fanOuts).toHaveLength(0);
		resetDb();
		const capped = deps(settings({ chainMode: "auto", maxActionsPerRun: 1 }));
		await processBatch(batch({ "203.0.113.1": attacker(), "203.0.113.2": attacker() }), capped.d, NOW);
		expect(capped.fanOuts).toHaveLength(0);
	});

	it("a failing fan-out never undoes the Edge block, and nothing is audited as fanned out", async () => {
		const { d, audits } = deps(settings({ chainMode: "auto" }), undefined, new Error("boom"));
		const r = await processBatch(batch({ "203.0.113.7": attacker() }), d, NOW);
		expect(r).toMatchObject({ blocked: 1 });
		expect(mockDb.responseAction.rows[0].outcome).toBe("blocked");
		expect(audits.map((a) => a.action)).not.toContain("ai_defense.chain.block_everywhere");
	});
});

describe("a person's approval of a waiting chain action", () => {
	const action = (over: Record<string, unknown> = {}) => ({ id: "ra_1", ruleId: "ai_defense.attack_chain", target: "203.0.113.7", targetKind: "client_ip", outcome: "blocked", ttlMinutes: 60, aiVerdict: { category: "TA0002" }, ...over });
	it("fans out like an automatic one", async () => {
		const { respond, fanOuts, audits } = deps(settings());
		expect(await fanOutApprovedAction(ENV, action(), NOW, respond)).toBe("blk_1");
		expect(fanOuts[0]).toMatchObject({ actor: "203.0.113.7", action: "block", ttlMinutes: 60 });
		expect(fanOuts[0].reason).toContain("exploitation");
		expect(audits[0]).toMatchObject({ action: "ai_defense.chain.block_everywhere", metadata: { decidedBy: "person" } });
	});
	it("leaves other rules' actions, and anything not in force, alone", async () => {
		const { respond, fanOuts } = deps(settings());
		expect(await fanOutApprovedAction(ENV, action({ ruleId: "rr_custom" }), NOW, respond)).toBeNull();
		expect(await fanOutApprovedAction(ENV, action({ outcome: "rejected" }), NOW, respond)).toBeNull();
		expect(await fanOutApprovedAction(ENV, action({ targetKind: "user" }), NOW, respond)).toBeNull();
		expect(fanOuts).toHaveLength(0);
	});
});

describe("fanOutChainBlock (the live fan-out)", () => {
	const req = (over: Partial<FanOutRequest> = {}): FanOutRequest => ({ env: ENV, actor: "203.0.113.7", action: "block", ttlMinutes: 15, reason: "AI Defense contained an attack chain (probing).", now: NOW, ...over });
	const envs = [{ databaseConfigId: "db_a", projectId: "proj_a", organisationId: "org_a", name: "production", projectName: "Shop" }];

	it("calls blockEverywhere once, as AI Defense, scoped to the chain's environment, origin containment", async () => {
		mockEnvironmentsOf.mockResolvedValue(envs);
		mockBlockEverywhere.mockResolvedValue({ id: "blk_9" });
		expect(await fanOutChainBlock(req())).toBe("blk_9");
		expect(mockEnvironmentsOf).toHaveBeenCalledWith("org_a", { ids: ["db_a"] });
		expect(mockBlockEverywhere).toHaveBeenCalledWith({
			organisationId: "org_a",
			userId: AI_DEFENSE_ACTOR,
			callerAddress: null,
			origin: "containment",
			environments: envs,
			now: NOW,
			request: { actor: { kind: "ip", value: "203.0.113.7" }, action: "block", paths: [], scope: { kind: "environment" }, ttlMinutes: 15, widenPaths: false, reason: "AI Defense contained an attack chain (probing)." },
		});
	});

	it("never doubles a block in force for the address in that environment", async () => {
		mockDb.blockAction.rows.push({ id: "blk_old", organisationId: "org_a", actorKind: "ip", actorValue: "203.0.113.7", databaseConfigIds: ["db_a"], undoneAt: null, expiresAt: new Date(NOW.getTime() + 60_000) });
		expect(await fanOutChainBlock(req())).toBeNull();
		expect(mockBlockEverywhere).not.toHaveBeenCalled();
	});

	it("blocks again once the earlier block is undone or expired, and refuses what is not an address", async () => {
		mockDb.blockAction.rows.push(
			{ id: "blk_undone", organisationId: "org_a", actorKind: "ip", actorValue: "203.0.113.7", databaseConfigIds: ["db_a"], undoneAt: NOW, expiresAt: new Date(NOW.getTime() + 60_000) },
			{ id: "blk_expired", organisationId: "org_a", actorKind: "ip", actorValue: "203.0.113.7", databaseConfigIds: ["db_a"], undoneAt: null, expiresAt: new Date(NOW.getTime() - 1) }
		);
		mockEnvironmentsOf.mockResolvedValue(envs);
		mockBlockEverywhere.mockResolvedValue({ id: "blk_new" });
		expect(await fanOutChainBlock(req())).toBe("blk_new");
		expect(await fanOutChainBlock(req({ actor: "not-an-ip" }))).toBeNull();
		expect(mockBlockEverywhere).toHaveBeenCalledTimes(1);
	});

	it("a person's block is theirs, reaching only the authorized environment of the chain", async () => {
		mockBlockEverywhere.mockResolvedValue({ id: "blk_p" });
		const foreign = { databaseConfigId: "db_b", projectId: "proj_b", organisationId: "org_b", name: "x", projectName: "y" };
		expect(await fanOutChainBlock(req({ by: { userId: "user_1", callerAddress: "198.51.100.1", environments: [...envs, foreign] } }))).toBe("blk_p");
		expect(mockEnvironmentsOf).not.toHaveBeenCalled();
		expect(mockBlockEverywhere).toHaveBeenCalledWith(expect.objectContaining({ userId: "user_1", callerAddress: "198.51.100.1", origin: "containment", environments: envs }));
	});

	it("a person with no authorized environment reaches nothing", async () => {
		expect(await fanOutChainBlock(req({ by: { userId: "user_1", callerAddress: null, environments: [] } }))).toBeNull();
		expect(mockBlockEverywhere).not.toHaveBeenCalled();
	});

	it("an environment outside the organization reaches nothing", async () => {
		mockEnvironmentsOf.mockResolvedValue([]);
		expect(await fanOutChainBlock(req())).toBeNull();
		expect(mockBlockEverywhere).not.toHaveBeenCalled();
	});
});
