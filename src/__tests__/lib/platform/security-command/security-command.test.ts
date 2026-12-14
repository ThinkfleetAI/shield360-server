/**
 * @jest-environment node
 *
 * SHIELD: Security command center — the pure rules and the aggregate read.
 *
 *   - input parsing (actions, cases), the threat level and MITRE tactics
 *   - the decision queue: pending, AI below threshold, would-block; decided
 *     and enforced targets drop out
 *   - the read names only the caller's environment (tenant predicate), stays
 *     bounded, and one cache entry serves everyone in the environment
 *   - what a caller sees: masked addresses merge by network, denied parts say
 *     so, and a new environment gets the setup checklist flags
 */

jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(), dataCollector: jest.fn() }));
jest.mock("@/lib/platform/traces/clickhouse-read", () => ({ traceReadScope: jest.fn(), queryScopedTracesSql: jest.fn() }));

import { TtlCache } from "@/lib/platform/security-command/cache";
import { attackCost } from "@/lib/platform/security-command/cost";
import { decisionQueue } from "@/lib/platform/security-command/queue";
import { clientsFor, composeSnapshot, readTraffic, seriesOf, type LiveRaw, type SccAccess, type TrafficRaw } from "@/lib/platform/security-command/read";
import { parseSccAct, parseSccCase, tacticCounts, tacticOfClient, threatLevel } from "@/lib/platform/security-command/shared";
import type { ResponseActionView } from "@/lib/platform/response-rules/shared";
import { tenantPredicate } from "@/lib/platform/collector/tenant";

const NOW = new Date("2026-11-17T12:00:00.000Z");
const ch = (iso: string) => iso.replace("T", " ").replace("Z", "");

const action = (over: Partial<ResponseActionView>): ResponseActionView => ({
	id: `a${Math.random().toString(36).slice(2, 8)}`,
	ruleId: "r1",
	ruleName: "Scanners",
	targetKind: "client_ip",
	target: "203.0.113.7",
	trigger: "path_scan",
	observed: 40,
	threshold: 30,
	windowSeconds: 60,
	summary: {},
	intended: "block",
	mode: "monitor",
	outcome: "monitored",
	reason: null,
	decidedBy: "rule",
	aiVerdict: null,
	expiresAt: null,
	undoneAt: null,
	createdAt: "2026-11-17T11:50:00.000Z",
	...over,
});

const ALL: SccAccess = { rules: true, act: true, cases: true, casesManage: true, analyst: true, aiSecurity: true, clientIps: true };

const emptyTraffic = (): TrafficRaw => ({
	stepSeconds: 300,
	start: new Date(NOW.getTime() - 3_600_000).toISOString(),
	end: NOW.toISOString(),
	clients: [],
	series: [],
	attacks: [],
	routes: [],
	categories: [],
	kinds: [],
	raspAttacks: [],
	raspRecent: [],
	raspRoutes: [],
	raspSeries: [],
	guard: [],
	ai: [],
});
const emptyLive = (): LiveRaw => ({
	recent: [],
	pending: [],
	active: [],
	activeCount: 0,
	settings: { aiAutoBlock: true, aiThreshold: 0.9, aiActions: ["block"], updatedAt: null },
	denyListed: 0,
	setup: { edgeInstances: 0, raspApps: 0, rules: 0, wafConfigured: false },
	cases: { latest: [], byStatus: {}, bySeverity: {} },
	analyst: { critical: 0, warning: 0, info: 0, latest: [], shadowAi: 0 },
});

describe("input", () => {
	it("checks every field of an action", () => {
		expect(parseSccAct(null)).toEqual({ field: "body" });
		expect(parseSccAct({ op: "nuke", target: "203.0.113.7" })).toEqual({ field: "op" });
		expect(parseSccAct({ op: "block", target: "" })).toEqual({ field: "target" });
		expect(parseSccAct({ op: "block", target: "203.0.113.7", ttlMinutes: 0 })).toEqual({ field: "ttlMinutes" });
		expect(parseSccAct({ op: "block", target: "203.0.113.7", ttlMinutes: 7 * 24 * 60 + 1 })).toEqual({ field: "ttlMinutes" });
		expect(parseSccAct({ op: "block", target: "203.0.113.7", ttlMinutes: 1.5 })).toEqual({ field: "ttlMinutes" });
		expect(parseSccAct({ op: "block", target: "203.0.113.7", sourceActionId: "bad id!" })).toEqual({ field: "sourceActionId" });
		expect(parseSccAct({ op: "dismiss" })).toEqual({ field: "actionId" });
		expect(parseSccAct({ op: "challenge", target: " 203.0.113.7 " })).toEqual({ op: "challenge", target: "203.0.113.7", ttlMinutes: 60, sourceActionId: null });
	});

	it("checks a case request", () => {
		expect(parseSccCase({ client: "" })).toEqual({ field: "client" });
		expect(parseSccCase({ client: "203.0.113.7", story: "yes" })).toEqual({ field: "story" });
		expect(parseSccCase({ client: "203.0.113.7", windowHours: 3 })).toEqual({ field: "windowHours" });
		expect(parseSccCase({ client: "203.0.113.7", story: true })).toEqual({ client: "203.0.113.7", story: true, windowHours: 1 });
	});
});

describe("threat level and tactics", () => {
	const quiet = { activeNow: 0, raspMonitored: 0, edgeMonitored: 0, pending: 0, critical: 0, warning: 0 };
	it("is quiet with nothing, and says why otherwise", () => {
		expect(threatLevel(quiet)).toEqual({ level: "quiet", reasons: [] });
		expect(threatLevel({ ...quiet, activeNow: 2 }).level).toBe("elevated");
		expect(threatLevel({ ...quiet, pending: 1 }).level).toBe("high");
		expect(threatLevel({ ...quiet, raspMonitored: 3, activeNow: 1 })).toEqual({ level: "critical", reasons: ["exploit_reached_app", "active_clients"] });
	});

	it("maps attacks and Edge categories to MITRE tactics", () => {
		expect(tacticOfClient(["sqli"], ["waf"])).toBe("TA0001");
		expect(tacticOfClient([], ["decoy"])).toBe("TA0043");
		expect(tacticOfClient(["command_injection"], [])).toBe("TA0002");
		const counts = tacticCounts({ categories: [{ category: "ratelimit", count: 5 }], wafAttacks: [{ value: "sqli", count: 3 }], raspAttacks: [{ value: "path_traversal", count: 2 }] });
		expect(counts.map((c) => [c.id, c.count])).toEqual([
			["TA0040", 5],
			["TA0001", 3],
			["TA0007", 2],
		]);
	});
});

describe("decision queue", () => {
	const settings = { aiThreshold: 0.9 };
	it("lists pending approvals first, then AI verdicts below the threshold, then would-blocks", () => {
		const q = decisionQueue(
			[
				action({ id: "would", outcome: "monitored", target: "198.51.100.1" }),
				action({ id: "ai", outcome: "alerted", target: "198.51.100.2", intended: "alert", aiVerdict: { isAttack: true, confidence: 0.7, category: "T1595", reasoning: "" } }),
				action({ id: "pend", outcome: "pending_approval", target: "198.51.100.3", mode: "enforce" }),
			],
			settings,
			NOW.getTime()
		);
		expect(q.map((i) => [i.id, i.kind])).toEqual([
			["pend", "pending"],
			["ai", "ai_below"],
			["would", "would_block"],
		]);
		expect(q[1].confidence).toBe(0.7);
	});

	it("leaves out decided records, confident verdicts, alerts and targets already enforced", () => {
		const q = decisionQueue(
			[
				action({ id: "dismissed", reason: "dismissed" }),
				action({ id: "sure", aiVerdict: { isAttack: true, confidence: 0.95, category: "x", reasoning: "" }, intended: "alert", outcome: "alerted", target: "198.51.100.9" }),
				action({ id: "alertOnly", intended: "alert", target: "198.51.100.8" }),
				action({ id: "enforced", target: "198.51.100.7" }),
				action({ id: "active", outcome: "blocked", target: "198.51.100.7", expiresAt: "2026-11-17T13:00:00.000Z" }),
				action({ id: "dup1", target: "198.51.100.6", createdAt: "2026-11-17T11:59:00.000Z" }),
				action({ id: "dup2", target: "198.51.100.6", createdAt: "2026-11-17T11:00:00.000Z" }),
			],
			settings,
			NOW.getTime()
		);
		expect(q.map((i) => i.id)).toEqual(["dup1"]);
	});
});

describe("the read", () => {
	it("names only this environment and keeps every read bounded", async () => {
		const traces: string[] = [];
		const collector: string[] = [];
		const reader = {
			traces: jest.fn(async (db: string, build: (t: string) => { sql: string }) => {
				expect(db).toBe("db_a");
				traces.push(build("otel_traces").sql);
				return [];
			}),
			collector: jest.fn(async (db: string, sql: string) => {
				expect(db).toBe("db_a");
				collector.push(sql);
				return [];
			}),
		};
		await readTraffic("db_a", { start: new Date(NOW.getTime() - 3_600_000), end: NOW }, true, reader);
		expect(traces).toHaveLength(6);
		expect(collector).toHaveLength(6);
		for (const sql of collector) expect(sql).toContain(tenantPredicate("db_a"));
		for (const sql of [...traces, ...collector]) expect(/LIMIT|GROUP BY/.test(sql)).toBe(true);
		// No AI security read for a caller without its permission.
		collector.length = 0;
		await readTraffic("db_a", { start: new Date(NOW.getTime() - 3_600_000), end: NOW }, false, reader);
		expect(collector).toHaveLength(5);
	});

	it("a read that fails leaves only its part out", async () => {
		const reader = {
			traces: jest.fn(async () => {
				throw new Error("boom");
			}),
			collector: jest.fn(async () => [{ app: "shop", attack: "sql_injection", events: 3, blocked: 1, monitored: 2 }]),
		};
		const raw = await readTraffic("db_a", { start: new Date(NOW.getTime() - 3_600_000), end: NOW }, false, reader);
		expect(raw.clients).toBeNull();
		expect(raw.raspAttacks).toHaveLength(1);
	});

	it("one cache entry serves every caller of an environment until it expires", async () => {
		const cache = new TtlCache();
		let t = 0;
		const load = jest.fn(async () => "value");
		const [a, b] = await Promise.all([cache.get("db_a|x", 15_000, load, () => t), cache.get("db_a|x", 15_000, load, () => t)]);
		expect(a.value).toBe("value");
		expect(b.value).toBe("value");
		t = 10_000;
		await cache.get("db_a|x", 15_000, load, () => t);
		expect(load).toHaveBeenCalledTimes(1);
		t = 16_000;
		await cache.get("db_a|x", 15_000, load, () => t);
		expect(load).toHaveBeenCalledTimes(2);
		await cache.get("db_b|x", 15_000, load, () => t);
		expect(load).toHaveBeenCalledTimes(3);
		cache.invalidate("db_a|");
		await cache.get("db_a|x", 15_000, load, () => t);
		expect(load).toHaveBeenCalledTimes(4);
		const failing = jest.fn(async () => {
			throw new Error("no");
		});
		await expect(cache.get("db_c|x", 15_000, failing, () => t)).rejects.toThrow("no");
		await expect(cache.get("db_c|x", 15_000, failing, () => t)).rejects.toThrow("no");
		expect(failing).toHaveBeenCalledTimes(2);
	});
});

describe("what a caller sees", () => {
	const rows = [
		{ client: "203.0.113.7", network: "203.0.113.0/24", kind: "scanner", events: 10, blocked: 4, monitored: 6, rules: ["waf.matched"], attacks: ["sqli"], routes: ["/login"], apps: ["shop"], first: ch("2026-11-17T11:00:00.000Z"), last: ch("2026-11-17T11:55:00.000Z") },
		{ client: "203.0.113.9", network: "203.0.113.0/24", kind: "scanner", events: 5, blocked: 0, monitored: 5, rules: ["deception.hit"], attacks: [], routes: ["/.env"], apps: ["shop"], first: ch("2026-11-17T11:10:00.000Z"), last: ch("2026-11-17T11:58:00.000Z") },
	];

	it("full addresses for those who may block; one row per network for everyone else", () => {
		expect(clientsFor(rows, true, [], NOW.getTime()).map((c) => c.client)).toEqual(["203.0.113.9", "203.0.113.7"]);
		const masked = clientsFor(rows, false, [], NOW.getTime());
		expect(masked).toHaveLength(1);
		expect(masked[0]).toMatchObject({ client: "203.0.113.0/24", masked: true, events: 15, blocked: 4 });
		expect(JSON.stringify(masked)).not.toContain("203.0.113.7");
	});

	it("marks a client a block covers", () => {
		const block = action({ id: "b1", outcome: "blocked", target: "203.0.113.7", expiresAt: "2026-11-17T13:00:00.000Z" });
		const [c] = clientsFor([rows[0]], true, [block], NOW.getTime());
		expect(c.active).toEqual({ id: "b1", outcome: "blocked", expiresAt: "2026-11-17T13:00:00.000Z" });
	});

	it("masks queue and block targets, and refuses parts the role does not reach", () => {
		const live = { ...emptyLive(), recent: [action({ id: "w", target: "198.51.100.1" })], active: [action({ id: "b", outcome: "blocked", target: "198.51.100.2", expiresAt: "2026-11-17T13:00:00.000Z" })], activeCount: 1 };
		const traffic = { ...emptyTraffic(), clients: rows };
		const limited = composeSnapshot({ window: "1h", now: NOW, traffic, live, access: { ...ALL, clientIps: false, cases: false, analyst: false, aiSecurity: false }, cachedSeconds: 15 });
		expect(JSON.stringify(limited)).not.toMatch(/198\.51\.100\.[12]\b(?!\.)/);
		expect(limited.queue.state === "ok" && limited.queue.data[0].target).toBe("198.51.100.0/24");
		expect(limited.cases).toEqual({ state: "denied" });
		expect(limited.detections).toEqual({ state: "denied" });
		expect(limited.ai).toEqual({ state: "denied" });
		expect(limited.strip.openSevere).toBeNull();
		expect(limited.strip.awaitingTriage).toBeNull();
		const noRules = composeSnapshot({ window: "1h", now: NOW, traffic, live, access: { ...ALL, rules: false }, cachedSeconds: 15 });
		expect(noRules.queue).toEqual({ state: "denied" });
		expect(noRules.blocks).toEqual({ state: "denied" });
		expect(noRules.strip.blocksInForce).toBeNull();
		expect(noRules.feed.every((f) => f.kind !== "rule")).toBe(true);
	});

	it("counts clients active in the last 15 minutes and builds the feed newest first", () => {
		const s = composeSnapshot({ window: "1h", now: NOW, traffic: { ...emptyTraffic(), clients: rows }, live: emptyLive(), access: ALL, cachedSeconds: 15 });
		expect(s.strip.activeNow).toBe(2);
		expect(s.feed.map((f) => f.id)).toEqual(["edge:203.0.113.9", "edge:203.0.113.7"]);
		expect(s.setup.edge).toBe(true);
	});

	it("a new environment reads as not set up, with every part empty rather than failed", () => {
		const s = composeSnapshot({ window: "24h", now: NOW, traffic: emptyTraffic(), live: emptyLive(), access: ALL, cachedSeconds: 60 });
		expect(s.setup).toEqual({ edge: false, waf: false, rasp: false, rules: false });
		expect(s.feed).toEqual([]);
		expect(s.who.state).toBe("ok");
		expect(s.strip.threat).toBe("quiet");
	});

	it("a failed read is failed, not zero", () => {
		const s = composeSnapshot({ window: "1h", now: NOW, traffic: { ...emptyTraffic(), clients: null, series: null, raspAttacks: null }, live: { ...emptyLive(), cases: null }, access: ALL, cachedSeconds: 15 });
		expect(s.who).toEqual({ state: "failed" });
		expect(s.blocked).toEqual({ state: "failed" });
		expect(s.cases).toEqual({ state: "failed" });
	});

	it("adds Edge and RASP decisions into every bucket of the window", () => {
		const points = seriesOf({
			stepSeconds: 300,
			start: "2026-11-17T11:00:00.000Z",
			end: "2026-11-17T12:00:00.000Z",
			series: [{ at: "2026-11-17 11:05:00.000000000", key: "blocked", count: 2 }],
			raspSeries: [{ at: "2026-11-17 11:05:00", blocked: 1, monitored: 4 }],
		});
		expect(points).toHaveLength(13);
		expect(points.find((p) => p.at === "2026-11-17T11:05:00.000Z")).toEqual({ at: "2026-11-17T11:05:00.000Z", blocked: 3, monitored: 4 });
	});
});

describe("cost of attacks", () => {
	it("prices attack requests that reached an app at its cost per request, and says what it could not price", () => {
		const report = {
			empty: false,
			requests: { routes: [{ app: "shop", route: "/", requests: 1000, share: 1, cost: 2, monthly: 0, perThousand: 2 }], customers: [], untagged: null, unsplitApps: [] },
		};
		const cost = attackCost(
			[
				{ app: "shop", events: 600, blocked: 100 },
				{ app: "blog", events: 10, blocked: 0 },
			],
			report
		);
		expect(cost.apps).toEqual([{ app: "shop", reached: 500, perThousandUsd: 2, costUsd: 1 }]);
		expect(cost.totalUsd).toBe(1);
		expect(cost.unpriced).toEqual(["blog"]);
		expect(attackCost([{ app: "shop", events: 1, blocked: 0 }], { empty: true }).empty).toBe(true);
	});
});
