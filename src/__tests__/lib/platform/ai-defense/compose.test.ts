/**
 * @jest-environment node
 *
 * SHIELD: AI Defense command center — composing the answer (pure).
 *   - client types derived from today's sources, replaced by Defend's when it lands;
 *   - phase 1 traps and phase 3 rogue scores show "not yet available" until
 *     their providers register, then light up; a provider that fails is a
 *     partial answer, never a zero;
 *   - "needs attention" ranks by severity, groups repeats and names a next step;
 *   - every layer's status is honest: active, monitor only, off, not installed.
 */

jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn() }));
jest.mock("@/lib/platform/traces/clickhouse-read", () => ({ traceReadScope: jest.fn(), queryScopedTracesSql: jest.fn() }));

import { composeAidSnapshot, derivedClientTypes, readAidExternal, raspStateOf, type AidAccess, type AidLiveRaw, type AidTrafficRaw } from "@/lib/platform/ai-defense/read";
import { registerClientTypeProvider, registerRogueProvider, registerTrapProvider, resetAiDefenseProviders } from "@/lib/platform/ai-defense/providers";
import { statusOf } from "@/lib/platform/ai-defense/attention";

const NOW = new Date("2026-11-19T12:00:00.000Z");
const ALL: AidAccess = { traffic: true, agents: true, killSwitch: true, responseRules: true, act: true, approvals: true, decideApprovals: true, decideRasp: true, cases: true, clientIps: false };
const SCOPE = { databaseConfigId: "db_a", projectId: "p", organisationId: "o" };

const traffic = (over: Partial<AidTrafficRaw> = {}): AidTrafficRaw => ({
	start: new Date(NOW.getTime() - 3_600_000).toISOString(),
	end: NOW.toISOString(),
	rules: [
		{ value: "deception.hit", count: 4 },
		{ value: "bot.fake", count: 2 },
		{ value: "challenge.issued", count: 3 },
	],
	kinds: [
		{ value: "browser", count: 10 },
		{ value: "bot", count: 5 },
		{ value: "scanner", count: 1 },
		{ value: "unknown", count: 2 },
	],
	decisions: [
		{ key: "blocked", count: 7 },
		{ key: "monitored", count: 9 },
	],
	wafAttacks: [{ value: "sqli", count: 3 }],
	raspAttacks: [
		{ app: "payments-api", attack: "sql_injection", events: 5, blocked: 0, monitored: 5 },
		{ app: "payments-api", attack: "deception", events: 1, blocked: 1, monitored: 0 },
	],
	...over,
});

const live = (over: Partial<AidLiveRaw> = {}): AidLiveRaw => ({
	agents: [
		{ id: "ag_1", name: "billing-bot", lastUsedAt: NOW, profile: { riskTier: "high", killedAt: null, killReason: "", killedByUserId: null, dailySpendUsd: 10 } },
		{ id: "ag_2", name: "scraper", lastUsedAt: null, profile: null },
	],
	agentTotal: 2,
	killed: [],
	killedCount: 0,
	gateway: [{ agentId: "ag_1", status: "denied", action: "delete", count: 2 }],
	decisions: [{ agentId: "ag_1", outcome: "deny", count: 1 }],
	spend: [{ agentId: "ag_1", today: 12.5 }],
	protectMode: "observe",
	approvals: [],
	responsePending: [],
	inbound: [
		{ status: "verified", blocked: false, count: 6 },
		{ status: "absent", blocked: false, count: 2 },
		{ status: "invalid", blocked: true, count: 3 },
	],
	operators: [],
	cases: { byStatus: { new: 1, investigating: 2 }, latest: [] },
	setup: { edgeInstances: 1, edge: [{ name: "edge-1", health: "ok", lastHeartbeatAt: NOW }], raspApps: 2, rasp: [{ app: "payments-api", state: "monitor" }, { app: "web", state: "active" }] },
	...over,
});

const UNAVAILABLE = { clientTypes: "unavailable", traps: "unavailable", rogue: "unavailable", contained: "unavailable" } as const;

afterEach(() => resetAiDefenseProviders());

describe("client types", () => {
	it("derives the split from Edge kinds and inbound decisions", () => {
		expect(derivedClientTypes(traffic().kinds, live().inbound)).toEqual({ human: 10, verified_agent: 6, unverified_automation: 5 + 1 + 2, suspected_ai_agent: 3, unclassified: 2 });
	});

	it("says unknown, never zero, for a source that was not read", () => {
		expect(derivedClientTypes(null, null)).toEqual({ human: null, verified_agent: null, unverified_automation: null, suspected_ai_agent: null, unclassified: null });
	});

	it("uses Defend's classification once it registers", async () => {
		registerClientTypeProvider({ available: true, read: async () => ({ human: 1, verified_agent: 2, unverified_automation: 3, suspected_ai_agent: 4, unclassified: 0 }) });
		const external = await readAidExternal(SCOPE, NOW, []);
		const snap = composeAidSnapshot({ now: NOW, traffic: traffic(), live: live(), external, access: ALL, cachedSeconds: 15 });
		expect(snap.attackers.state === "ok" && snap.attackers.data.clientTypes).toEqual({ source: "defend", unit: "events", counts: { human: 1, verified_agent: 2, unverified_automation: 3, suspected_ai_agent: 4, unclassified: 0 } });
		expect(snap.status.defend?.state).toBe("active");
	});
});

describe("providers", () => {
	it("shows phase 1 traps and phase 3 rogue scores as not yet available", () => {
		const snap = composeAidSnapshot({ now: NOW, traffic: traffic(), live: live(), external: UNAVAILABLE, access: ALL, cachedSeconds: 15 });
		const a = snap.attackers.state === "ok" ? snap.attackers.data : null;
		expect(a?.traps).toEqual({ edgeDecoy: 4, raspDecoy: 1, defend: null, honeypots: null });
		const r = snap.roster.state === "ok" ? snap.roster.data : null;
		expect(r?.rogueAvailable).toBe(false);
		expect(r?.agents.every((x) => x.rogue === null)).toBe(true);
		expect(snap.unavailable).toEqual([]);
	});

	it("lights up when the providers register", async () => {
		registerTrapProvider({ available: true, read: async () => ({ llmTripwires: 2, fakeMcpTools: 1, tarpit: 5 }) });
		registerRogueProvider({ available: true, scores: async () => new Map([["ag_1", { score: 82, level: "high" }]]), contained: async () => 1 });
		const external = await readAidExternal(SCOPE, NOW, ["ag_1", "ag_2"]);
		const snap = composeAidSnapshot({ now: NOW, traffic: traffic(), live: live({ killedCount: 1 }), external, access: ALL, cachedSeconds: 15 });
		const a = snap.attackers.state === "ok" ? snap.attackers.data : null;
		expect(a?.traps.defend).toEqual({ llmTripwires: 2, fakeMcpTools: 1, tarpit: 5 });
		const r = snap.roster.state === "ok" ? snap.roster.data : null;
		expect(r?.agents.find((x) => x.id === "ag_1")?.rogue).toEqual({ score: 82, level: "high" });
		expect(snap.strip.agentsContained).toBe(2);
		// decoys 4 + 1, fake crawlers 2, inbound refused 3, Defend traps 8
		expect(snap.strip.aiAttackersStopped).toBe(18);
	});

	it("a provider that fails is a named gap, not a zero", async () => {
		registerTrapProvider({ available: true, read: async () => Promise.reject(new Error("down")) });
		const external = await readAidExternal(SCOPE, NOW, []);
		const snap = composeAidSnapshot({ now: NOW, traffic: traffic(), live: live(), external, access: ALL, cachedSeconds: 15 });
		expect(snap.unavailable).toContain("traps");
		expect(snap.attackers.state === "ok" && snap.attackers.data.traps.defend).toBeNull();
	});
});

describe("needs attention", () => {
	const snap = () => composeAidSnapshot({ now: NOW, traffic: traffic(), live: live(), external: UNAVAILABLE, access: ALL, cachedSeconds: 15 });

	it("ranks by severity, issues before setup gaps, one item per kind with a next step", () => {
		const items = snap().attention;
		const order = ["critical", "high", "medium", "low"];
		for (let i = 1; i < items.length; i++) expect(order.indexOf(items[i].severity)).toBeGreaterThanOrEqual(order.indexOf(items[i - 1].severity));
		expect(new Set(items.map((i) => i.id)).size).toBe(items.length);
		for (const i of items) {
			expect(i.action?.href).toMatch(/^(\/|#)/);
			expect(i.text).not.toMatch(/[a-z]+\.[a-z_]+/); // no raw rule codes such as deception.hit
		}
		const ids = items.map((i) => i.id);
		expect(ids).toEqual(expect.arrayContaining(["decoys", "fake_crawlers", "inbound_invalid", "rasp_unblocked", "over_budget", "refused", "cases_triage", "rasp_monitor", "protect_monitor", "unenrolled"]));
	});

	it("says where and how bad in one plain sentence", () => {
		const items = snap().attention;
		expect(items.find((i) => i.id === "rasp_unblocked")?.text).toBe("5 attacks were reported but not blocked in the last hour (payments-api).");
		expect(items.find((i) => i.id === "rasp_monitor")?.text).toContain("1 app (payments-api)");
		expect(items.find((i) => i.id === "over_budget")?.text).toContain("billing-bot");
	});

	it("turns nothing the role cannot see into an item", () => {
		const items = composeAidSnapshot({ now: NOW, traffic: traffic(), live: live(), external: UNAVAILABLE, access: { ...ALL, agents: false, cases: false, approvals: false, responseRules: false }, cachedSeconds: 15 }).attention;
		const ids = items.map((i) => i.id);
		for (const hidden of ["over_budget", "refused", "cases_triage", "inbound_invalid", "protect_monitor", "unenrolled", "killed"]) expect(ids).not.toContain(hidden);
		expect(JSON.stringify(items)).not.toContain("billing-bot");
	});

	it("names a missing Edge and an unhealthy one", () => {
		const missing = composeAidSnapshot({ now: NOW, traffic: traffic({ rules: [] }), live: live({ setup: { edgeInstances: 0, edge: [], raspApps: 0, rasp: [] } }), external: UNAVAILABLE, access: ALL, cachedSeconds: 15 });
		expect(missing.attention.map((i) => i.id)).toEqual(expect.arrayContaining(["edge_missing", "rasp_missing"]));
		const stale = composeAidSnapshot({
			now: NOW,
			traffic: traffic(),
			live: live({ setup: { edgeInstances: 1, edge: [{ name: "edge-eu", health: "ok", lastHeartbeatAt: new Date(NOW.getTime() - 60 * 60_000) }], raspApps: 0, rasp: [] } }),
			external: UNAVAILABLE,
			access: ALL,
			cachedSeconds: 15,
		});
		expect(stale.attention.find((i) => i.id === "edge_unhealthy")?.text).toContain("edge-eu");
	});
});

describe("status", () => {
	it("reports RASP honestly per app", () => {
		expect(raspStateOf({ enabled: true, killSwitch: false, mode: "block", followDefaults: false }, "monitor")).toBe("active");
		expect(raspStateOf({ enabled: true, killSwitch: false, mode: "block", followDefaults: true }, "monitor")).toBe("monitor");
		expect(raspStateOf({ enabled: true, killSwitch: true, mode: "block", followDefaults: false }, "block")).toBe("off");
		expect(raspStateOf({ enabled: false, killSwitch: false, mode: "block", followDefaults: false }, "block")).toBe("off");
	});

	it("calls the gateway active only when Protect enforces", () => {
		const base = { edge: [], edgeEvents: false, rasp: [], agents: 1, defend: false, now: NOW.getTime() };
		expect(statusOf({ ...base, protectMode: "enforced" }).gateway.state).toBe("active");
		expect(statusOf({ ...base, protectMode: "warn" }).gateway.state).toBe("monitor");
		expect(statusOf({ ...base, protectMode: null }).gateway.state).toBe("monitor");
		expect(statusOf({ ...base, agents: 0, protectMode: null }).gateway.state).toBe("not_installed");
		expect(statusOf({ ...base, protectMode: null }).edge.state).toBe("not_installed");
		expect(statusOf({ ...base, protectMode: null, rasp: [{ state: "active" }, { state: "monitor" }] }).rasp).toEqual({ state: "monitor", active: 1, monitor: 1, off: 0 });
	});
});
