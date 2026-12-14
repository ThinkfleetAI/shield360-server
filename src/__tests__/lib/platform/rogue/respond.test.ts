/**
 * @jest-environment node
 *
 * SHIELD: AI Defense — "detect once, block everywhere": an event flush turns a
 * confirmed chain into a response action Edge picks up (the response rules'
 * path, with their guardrails), measures time to contain, and never acts on
 * the allow list, private or console addresses, verified crawlers, or twice.
 */
const { model } = require("../../../fixtures/alerts-db.js");

const mockDb: Record<string, any> = {};
function resetDb() {
	for (const name of ["attackChain", "responseAction", "aiDefenseRun", "agentIdentity"]) {
		mockDb[name] = model(name, { defaults: () => ({ createdAt: new Date(), updatedAt: new Date() }), unique: name === "attackChain" ? [["databaseConfigId", "actorKind", "actor"]] : [] });
	}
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
const mockInvalidate = jest.fn();
jest.mock("@/lib/platform/response-rules/delivery-cache", () => ({ invalidateDelivery: (...a: unknown[]) => mockInvalidate(...a) }));

import { emptyState, type ChainState } from "@/lib/platform/rogue/chains/classify";
import { decideChain } from "@/lib/platform/rogue/chains/respond";
import { processBatch, type EngineDeps } from "@/lib/platform/rogue/engine";
import { AID_DEFAULTS, type AiDefenseSettingsView } from "@/lib/platform/rogue/shared";

const NOW = new Date("2026-11-19T12:00:00Z");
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
const deps = (s: AiDefenseSettingsView, guard = { allow: [] as string[], protectedAddresses: new Set<string>() as ReadonlySet<string> }) => {
	const alerts: any[] = [];
	const audits: string[] = [];
	const d: EngineDeps = {
		contain: { mayContain: async () => true, audit: async () => undefined, emit: async () => undefined, kill: async () => undefined },
		respond: { guard: async () => guard, emit: async (a) => void alerts.push(a), audit: async (_o, action) => void audits.push(action) },
		readTraces: async () => [],
		settings: async () => s,
	};
	return { d, alerts, audits };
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
	mockInvalidate.mockClear();
});

describe("event flush to Edge block", () => {
	it("auto: blocks a machine-speed attacker at once with a short TTL, tells Edge, and records time to contain", async () => {
		const { d, alerts, audits } = deps(settings({ chainMode: "auto" }));
		const r = await processBatch(batch({ "203.0.113.7": attacker() }), d, NOW);
		expect(r).toMatchObject({ chains: 1, blocked: 1 });
		const action = mockDb.responseAction.rows[0];
		expect(action).toMatchObject({ targetKind: "client_ip", target: "203.0.113.7", outcome: "blocked", ruleId: "ai_defense.attack_chain", decidedBy: "rule", ttlMinutes: 15, mode: "enforce" });
		expect(action.expiresAt.getTime()).toBe(NOW.getTime() + 15 * 60_000);
		expect(action.summary.time_to_contain_ms).toBe(2000);
		expect(action.aiVerdict.reasoning).toMatch(/203\.0\.113\.7 reached probing at machine speed/);
		expect(mockInvalidate).toHaveBeenCalledWith("db_a");
		const chain = mockDb.attackChain.rows[0];
		expect(chain).toMatchObject({ confirmed: true, fastPath: "machine_breadth", responseActionId: action.id, timeToContainMs: 2000 });
		expect(alerts[0]).toMatchObject({ kind: "ai_security.attacker_contained", severity: "critical" });
		expect(JSON.stringify(alerts[0])).not.toContain("203.0.113.7");
		expect(audits).toContain("ai_defense.chain.blocked");
	});

	it("does not act twice on one chain while its block is in force, and merges counts", async () => {
		const { d } = deps(settings({ chainMode: "auto" }));
		await processBatch(batch({ "203.0.113.7": attacker() }), d, NOW);
		await processBatch(batch({ "203.0.113.7": attacker({ requests: 5 }) }), d, new Date(NOW.getTime() + 5000));
		expect(mockDb.responseAction.rows).toHaveLength(1);
		expect(mockDb.attackChain.rows[0].state.requests).toBe(125);
	});

	it("monitor (default) records what it would have done and blocks nothing", async () => {
		const { d, alerts } = deps(settings());
		await processBatch(batch({ "203.0.113.7": attacker() }), d, NOW);
		expect(mockDb.responseAction.rows[0]).toMatchObject({ outcome: "monitored", mode: "monitor", expiresAt: null });
		expect(mockInvalidate).not.toHaveBeenCalled();
		expect(alerts).toHaveLength(0);
	});

	it("approve waits for a person in the existing approval flow", async () => {
		const { d, alerts } = deps(settings({ chainMode: "approve" }));
		await processBatch(batch({ "203.0.113.7": attacker() }), d, NOW);
		expect(mockDb.responseAction.rows[0]).toMatchObject({ outcome: "pending_approval", expiresAt: null });
		expect(alerts[0].kind).toBe("ai_security.attacker_containment_pending");
	});

	it("never blocks a private address, the allow list, a console address or a verified crawler", async () => {
		const guard = { allow: ["198.51.100.0/24"], protectedAddresses: new Set(["192.0.2.50"]) as ReadonlySet<string> };
		const { d } = deps(settings({ chainMode: "auto" }), guard);
		await processBatch(batch({ "10.0.0.5": attacker(), "198.51.100.9": attacker(), "192.0.2.50": attacker(), "192.0.2.60": attacker({ kinds: ["bot"] }) }), d, NOW);
		const outcomes = Object.fromEntries(mockDb.responseAction.rows.map((r: any) => [r.target, [r.outcome, r.reason]]));
		expect(outcomes).toEqual({ "10.0.0.5": ["alerted", "private"], "192.0.2.50": ["alerted", "console_address"], "192.0.2.60": ["alerted", "verified_agent"] });
		expect(mockInvalidate).not.toHaveBeenCalled();
	});

	it("over the run's cap blocks none and raises one critical alert", async () => {
		const { d, alerts } = deps(settings({ chainMode: "auto", maxActionsPerRun: 2 }));
		await processBatch(batch({ "203.0.113.1": attacker(), "203.0.113.2": attacker(), "203.0.113.3": attacker() }), d, NOW);
		expect(mockDb.responseAction.rows).toHaveLength(0);
		expect(alerts.filter((a) => a.kind === "ai_security.containment_held")).toHaveLength(1);
	});

	it("ties a RASP finding to its client through one tiny trace read, then blocks on RASP plus probing", async () => {
		const { d } = deps(settings({ chainMode: "auto" }));
		const reads: string[] = [];
		d.readTraces = async (_t, built) => {
			reads.push(built.sql);
			return [{ trace: "c".repeat(32), actor: "203.0.113.20" }];
		};
		const b = batch({ "203.0.113.20": { ...emptyState(), requests: 3, wafEvents: 1, wafRules: ["942100"], firstMs: NOW.getTime() - 1000, lastMs: NOW.getTime() } });
		b.unresolved.set("c".repeat(32), { state: { ...emptyState(), raspFindings: 1, raspAttacks: ["sql_injection"], raspRules: ["sqli.userinput"], traces: ["c".repeat(32)] }, detectedMs: NOW.getTime() - 500 });
		await processBatch(b, d, NOW);
		expect(reads).toHaveLength(1);
		expect(reads[0]).toContain("TraceId IN {traces:Array(String)}");
		expect(mockDb.attackChain.rows[0]).toMatchObject({ stage: "exploitation", fastPath: "rasp_plus_probing" });
		expect(mockDb.responseAction.rows[0].outcome).toBe("blocked");
	});
});

describe("decideChain", () => {
	const guard = { allow: [], protectedAddresses: new Set<string>() as ReadonlySet<string> };
	const chain = { actor: "203.0.113.7", confirmed: true, state: attacker(), c: { fastPath: null } as any };
	const s = { chainMode: "auto" as const, chainAction: "challenge" as const, chainTtlMinutes: 60 };
	it("honors a person's undo or rejection for the chain", () => {
		expect(decideChain(chain, { outcome: "undone", expired: false }, false, guard, s)).toEqual({ kind: "skip", reason: "person_decided" });
		expect(decideChain(chain, { outcome: "rejected", expired: false }, false, guard, s)).toEqual({ kind: "skip", reason: "person_decided" });
	});
	it("acts again once its block expired, uses the setting's action and TTL, and skips what another rule already blocks", () => {
		expect(decideChain(chain, { outcome: "blocked", expired: true }, false, guard, s)).toEqual({ kind: "act", outcome: "challenged", reason: null, ttlMinutes: 60 });
		expect(decideChain(chain, null, true, guard, s)).toEqual({ kind: "skip", reason: "already_blocked" });
		expect(decideChain({ ...chain, confirmed: false }, null, false, guard, s)).toEqual({ kind: "skip", reason: "not_confirmed" });
	});
});
