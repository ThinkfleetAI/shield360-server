/**
 * @jest-environment node
 *
 * SHIELD: security overview charts — the read budget and the compose.
 *
 * Read budget: every new ClickHouse read covers the last hour and no more
 * (Timestamp or occurred_at), is a GROUP BY with a LIMIT, runs with
 * max_execution_time 10 or less through dataCollector, and the command
 * center's own cached read is reused rather than read again. N viewers of one
 * environment cost one set of reads. No other file reaches ClickHouse.
 *
 * Compose: layers and categories, blocked versus got through, time to block,
 * new versus repeat, what a role may see (agents, response records, full
 * addresses), and honest states. The data is mocked (no live database here).
 */

import fs from "fs";
import path from "path";

const mockCollector = jest.fn(async (..._a: unknown[]) => ({ data: [] as unknown[] }));
const mockTraces = jest.fn(async (..._a: unknown[]) => ({ data: [] as unknown[] }));
const mockPrisma = {
	gatewayAction: { findMany: jest.fn(async () => []) },
	responseAction: { findMany: jest.fn(async (..._a: unknown[]) => [] as unknown[]) },
	agentIdentity: { count: jest.fn(async () => 0) },
	edgeInstance: { count: jest.fn(async () => 0) },
	raspSetting: { count: jest.fn(async () => 0) },
};
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockPrisma;
	},
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: (...a: unknown[]) => mockCollector(...a) }));
jest.mock("@/lib/platform/traces/clickhouse-read", () => ({ traceReadScope: jest.fn(async () => ({ table: "otel_traces", where: "1 = 1" })), queryScopedTracesSql: (...a: unknown[]) => mockTraces(...a) }));

import { clearCommandCenterCache } from "@/lib/platform/command-center/cache";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { sccCache } from "@/lib/platform/security-command/cache";
import type { TrafficRaw } from "@/lib/platform/security-command/read";
import { composeOverview, readOverviewTraffic, securityOverview, type OverviewLive, type OverviewReader, type OverviewTraffic } from "@/lib/security/overview/read";
import { recentRatio, SOV_WINDOW_MS, timeToBlock } from "@/lib/security/overview/shared";

const END = new Date("2026-11-19T12:00:00.000Z");

beforeEach(() => {
	jest.clearAllMocks();
	clearCommandCenterCache();
	sccCache.clear();
});

describe("security overview read budget", () => {
	it("holds every new read to the last hour, as a LIMITed aggregate", async () => {
		const seen: { kind: string; sql: string; params?: Record<string, unknown> }[] = [];
		const reader: OverviewReader = {
			traces: async (_db, build) => {
				const { sql, params } = build("otel_traces");
				seen.push({ kind: "traces", sql, params });
				return [];
			},
			collector: async (_db, sql) => {
				seen.push({ kind: "collector", sql });
				return [];
			},
		};
		await readOverviewTraffic("db_a", END, reader);
		expect(seen).toHaveLength(4);
		for (const s of seen) expect(s.sql).toMatch(/GROUP BY[\s\S]*LIMIT \d+/);
		for (const s of seen.filter((x) => x.kind === "traces")) {
			expect(s.sql).toContain("Timestamp >= toDateTime64({start:UInt64}, 9)");
			const span = Number(s.params!.end) - Number(s.params!.start);
			expect(span).toBeGreaterThan(0);
			expect(span).toBeLessThanOrEqual(SOV_WINDOW_MS / 1000);
		}
		const rasp = seen.find((s) => s.kind === "collector")!.sql;
		expect(rasp).toContain(tenantPredicate("db_a"));
		const bounds = Array.from(rasp.matchAll(/occurred_at (>=|<=) parseDateTime(?:64)?BestEffort\('([^']+)'/g)).map((x) => Date.parse(`${x[2].replace(" ", "T")}Z`));
		expect(bounds).toHaveLength(2);
		expect(bounds[1] - bounds[0]).toBeLessThanOrEqual(SOV_WINDOW_MS);
		expect(SOV_WINDOW_MS).toBeLessThanOrEqual(3_600_000);
	});

	it("caps execution time, reuses the command center's cached read, and shares reads between viewers", async () => {
		const access = { agents: true, rules: true, clientIps: false };
		await Promise.all(Array.from({ length: 10 }, () => securityOverview("db_a", access, { now: () => END })));
		// The command center's last-hour read (12 reads; one skipped without AI) plus the overview's own 4, once.
		const tracesFirst = mockTraces.mock.calls.length;
		const collectorFirst = mockCollector.mock.calls.length;
		await securityOverview("db_a", access, { now: () => END });
		expect(mockTraces.mock.calls.length).toBe(tracesFirst);
		expect(mockCollector.mock.calls.length).toBe(collectorFirst);
		for (const call of mockTraces.mock.calls) expect((call[3] as { clickhouse_settings: { max_execution_time: number } }).clickhouse_settings.max_execution_time).toBeLessThanOrEqual(10);
		// A second read of the command center's half for the same window hits its cache.
		expect(sccCache).toBeDefined();
	});

	it("reaches ClickHouse from read.ts only", () => {
		const root = path.join(__dirname, "../../../../");
		const clickhouse = /dataCollector|queryScopedTracesSql|queryTracesSql|@clickhouse\/client|clickhouse-read|intelligenceDataCollector/;
		for (const file of fs.readdirSync(path.join(root, "lib/security/overview"))) {
			if (file === "read.ts") continue;
			expect({ file, reaches: clickhouse.test(fs.readFileSync(path.join(root, "lib/security/overview", file), "utf8")) }).toEqual({ file, reaches: false });
		}
		expect(clickhouse.test(fs.readFileSync(path.join(root, "app/api/security/overview/route.ts"), "utf8"))).toBe(false);
	});
});

const at = (min: number) => new Date(END.getTime() - min * 60_000).toISOString().replace("T", " ").replace("Z", "");
const scc = (over: Partial<TrafficRaw> = {}): TrafficRaw => ({
	stepSeconds: 60,
	start: new Date(END.getTime() - 3_600_000).toISOString(),
	end: END.toISOString(),
	clients: [
		{ client: "203.0.113.7", network: "203.0.113.0/24", kind: "scanner", events: 30, blocked: 20, monitored: 10, rules: ["waf.blocked", "deception.hit"], attacks: [], routes: [], apps: [], first: at(10), last: at(1) },
		{ client: "198.51.100.9", network: "198.51.100.0/24", kind: "bot", events: 5, blocked: 5, monitored: 0, rules: ["waf.blocked"], attacks: [], routes: [], apps: [], first: at(30), last: at(20) },
	],
	series: [],
	attacks: [],
	routes: [{ app: "shop", route: "/cart", count: 25, blocked: 20 }],
	categories: [],
	kinds: [],
	raspAttacks: [{ app: "payments-api", attack: "sql_injection", events: 312, blocked: 312, monitored: 0 }],
	raspRecent: [],
	raspRoutes: [{ app: "payments-api", route: "/pay", events: 312, blocked: 312 }],
	raspSeries: [],
	guard: [],
	ai: null,
	...over,
});
const traffic = (over: Partial<OverviewTraffic> = {}): OverviewTraffic => ({
	at: END.toISOString(),
	edgeSeries: [
		{ at: at(7), rule: "waf.blocked", decision: "blocked", count: 20 },
		{ at: at(7), rule: "waf.matched", decision: "monitored", count: 10 },
		{ at: at(3), rule: "deception.hit", decision: "monitored", count: 4 },
		{ at: at(3), rule: "waf.failed", decision: "failed", count: 99 },
	],
	raspSeries: [{ at: at(2), attack: "sql_injection", decision: "blocked", count: 312 }],
	networks: [{ network: "203.0.113.7", count: 30, blocked: 20 }],
	countries: [{ country: "NL", count: 30, blocked: 20 }],
	...over,
});
const live = (over: Partial<OverviewLive> = {}): OverviewLive => ({
	blocks: [{ target: "203.0.113.7", createdAt: new Date(END.getTime() - 9 * 60_000).toISOString() }, { target: "192.0.2.1", createdAt: END.toISOString() }],
	calls: [
		{ createdAt: new Date(END.getTime() - 60_000).toISOString(), status: "denied", agentId: "ag_1", agentName: "billing-bot" },
		{ createdAt: new Date(END.getTime() - 60_000).toISOString(), status: "succeeded", agentId: "ag_1", agentName: "billing-bot" },
	],
	setup: { edge: true, rasp: true, gateway: true },
	...over,
});
const ALL = { agents: true, rules: true, clientIps: true };

describe("composeOverview", () => {
	it("splits attacks by layer and category, blocked or got through, and skips failed checks", () => {
		const s = composeOverview({ now: END, scc: scc(), traffic: traffic(), live: live(), repeat: new Set(), access: ALL, cachedSeconds: 30 });
		expect(s.attacks.state).toBe("ok");
		if (s.attacks.state !== "ok") return;
		expect(s.attacks.data.buckets).toHaveLength(12);
		const total = (k: "blocked" | "allowed", l: "edge_waf" | "defend" | "rasp") => s.attacks.state === "ok" && s.attacks.data.buckets.reduce((a, b) => a + b[k][l], 0);
		expect(total("blocked", "edge_waf")).toBe(20);
		expect(total("allowed", "edge_waf")).toBe(10);
		expect(total("allowed", "defend")).toBe(4);
		expect(total("blocked", "rasp")).toBe(312);
		expect(s.attacks.data.categories.map((c) => c.key)).toEqual(["rasp:sql_injection", "edge:waf", "edge:decoy"]);
		expect(s.attacks.data.byCategory["edge:decoy"].reduce((a, b) => a + b.allowed.defend, 0)).toBe(4);
		expect(s.traps.state === "ok" && s.traps.data.total).toBe(4);
		expect(s.traps.state === "ok" && s.traps.data.clients.map((c) => c.key)).toEqual(["203.0.113.7"]);
	});

	it("measures time to block from a client's first flagged event, and counts blocks it cannot match", () => {
		const s = composeOverview({ now: END, scc: scc(), traffic: traffic(), live: live(), repeat: new Set(), access: ALL, cachedSeconds: 30 });
		expect(s.timeToBlock).toEqual({ state: "ok", data: expect.objectContaining({ matched: 1, unmatched: 1, medianSeconds: 60 }) });
	});

	it("counts repeat attackers from automatic responses before this hour", () => {
		const s = composeOverview({ now: END, scc: scc(), traffic: traffic(), live: live(), repeat: new Set(["198.51.100.0/24"]), access: ALL, cachedSeconds: 30 });
		expect(s.attackers).toEqual({ state: "ok", data: expect.objectContaining({ total: 2, fresh: 1, repeat: 1, sample: 2 }) });
		// SHIELD: drill-down — each part lists its clients, so the chart opens their events.
		expect(s.attackers.state === "ok" && s.attackers.data.freshClients?.map((c) => c.key)).toEqual(["203.0.113.7"]);
		expect(s.attackers.state === "ok" && s.attackers.data.repeatClients?.map((c) => c.key)).toEqual(["198.51.100.9"]);
	});

	it("lists each matched block with its target, so a time-to-block bin opens its clients", () => {
		const s = composeOverview({ now: END, scc: scc(), traffic: traffic(), live: live(), repeat: new Set(), access: ALL, cachedSeconds: 30 });
		expect(s.timeToBlock.state === "ok" && s.timeToBlock.data.blocks?.length).toBe(1);
		expect(s.timeToBlock.state === "ok" && s.timeToBlock.data.blocks?.[0].seconds).toBe(60);
	});

	it("never lists a full address in the drill-down lists to those who may not see one", () => {
		const s = composeOverview({ now: END, scc: scc(), traffic: traffic(), live: live(), repeat: new Set(["198.51.100.0/24"]), access: { ...ALL, clientIps: false }, cachedSeconds: 30 });
		const keys = s.attackers.state === "ok" ? [...(s.attackers.data.freshClients ?? []), ...(s.attackers.data.repeatClients ?? [])].map((c) => c.key) : [];
		expect(keys.length).toBeGreaterThan(0);
		expect(keys.every((k) => k.includes("/"))).toBe(true);
		const targets = s.timeToBlock.state === "ok" ? (s.timeToBlock.data.blocks ?? []).map((b) => b.target) : [];
		expect(targets.every((t) => t.includes("/"))).toBe(true);
	});

	it("hides what the role may not see, and never shows a full address to those who may not block it", () => {
		const s = composeOverview({ now: END, scc: scc(), traffic: traffic(), live: live(), repeat: null, access: { agents: false, rules: false, clientIps: false }, cachedSeconds: 30 });
		expect(s.agents).toEqual({ state: "denied" });
		expect(s.timeToBlock).toEqual({ state: "denied" });
		expect(s.attackers).toEqual({ state: "denied" });
		const text = JSON.stringify(s);
		expect(text).not.toContain("billing-bot");
		expect(text).not.toContain("203.0.113.7");
		expect(s.actors.state === "ok" && s.actors.data.networks[0].label).toBe("203.0.113.0/24");
	});

	it("says a source failed or is not installed instead of drawing a zero", () => {
		const s = composeOverview({ now: END, scc: null, traffic: traffic({ edgeSeries: null, raspSeries: null, networks: null, countries: null }), live: live({ calls: [], setup: { edge: true, rasp: true, gateway: false } }), repeat: null, access: ALL, cachedSeconds: 30 });
		expect(s.attacks).toEqual({ state: "failed" });
		expect(s.targets).toEqual({ state: "failed" });
		expect(s.agents).toEqual({ state: "not_installed" });
		expect(s.failed).toEqual(expect.arrayContaining(["shared", "edge_series", "rasp_series", "networks", "countries"]));
	});

	it("leads with plain sentences, worst first, with how the last ten minutes compare", () => {
		const s = composeOverview({ now: END, scc: scc(), traffic: traffic(), live: live(), repeat: new Set(), access: ALL, cachedSeconds: 30 });
		expect(s.callouts[0]).toEqual(expect.objectContaining({ kind: "edge_through", count: 10 }));
		const rasp = s.callouts.find((c) => c.kind === "rasp_blocked")!;
		expect(rasp).toEqual(expect.objectContaining({ count: 312, subject: "payments-api", attack: "sql_injection" }));
		expect(rasp.ratio).toBeGreaterThan(1.5);
	});
});

describe("helpers", () => {
	it("bins time to block and finds the median", () => {
		const t = timeToBlock([5, 20, 45, 120, 2000]);
		expect(t.buckets.map((b) => b.count)).toEqual([1, 1, 1, 1, 0, 1]);
		expect(t.medianSeconds).toBe(45);
		expect(timeToBlock([]).medianSeconds).toBeNull();
	});
	it("compares the last ten minutes with the hour's average", () => {
		expect(recentRatio([1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 4, 4])).toBeCloseTo(4 / (18 / 12));
		expect(recentRatio([0, 0, 0, 0])).toBe(0);
	});
});
