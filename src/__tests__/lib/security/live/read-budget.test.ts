/**
 * @jest-environment node
 *
 * SHIELD: live security views — the read budget. Prod ClickHouse is small
 * and saturated by ingest, so every ClickHouse read of the live map, the
 * attack stream, a node's story and the actor investigation:
 *   - covers a bounded window of raw events (map and stream 5 minutes, story
 *     15 minutes, actor 1 hour), bounded by Timestamp (spans) or occurred_at
 *     (the RASP table), and names this environment;
 *   - is an aggregate with a LIMIT (map, story) or a LIMITed newest-first list
 *     (stream, actor);
 *   - runs with max_execution_time 10 or less, through dataCollector;
 *   - is shared: N viewers of one environment cost one set of reads.
 * And no other file of the feature reaches ClickHouse.
 */

import fs from "fs";
import path from "path";

const mockCollector = jest.fn(async (..._a: unknown[]) => ({ data: [] as unknown[] }));
const mockTraces = jest.fn(async (..._a: unknown[]) => ({ data: [] as unknown[] }));
const mockPrisma = {
	gatewayAction: { groupBy: jest.fn(async () => []), findMany: jest.fn(async () => []) },
	responseAction: { findMany: jest.fn(async () => []) },
	agentAuthorizationProfile: { findMany: jest.fn(async () => []), findFirst: jest.fn(async () => null) },
	agentIdentity: { count: jest.fn(async () => 0), findFirst: jest.fn(async () => null) },
	edgeInstance: { count: jest.fn(async () => 0) },
	raspSetting: { count: jest.fn(async () => 0), findFirst: jest.fn(async () => null) },
	securityRuleSetVersion: { findFirst: jest.fn(async () => ({ appRoutes: { shop: ["shop-api"] } })), findMany: jest.fn(async () => []) },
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
import { cachedDetail, cachedDetailRange, cachedLiveMap, cachedReplay, readActor, readDetail, readLiveMap, readReplay, readStory, readStream, type LiveReader } from "@/lib/security/live/read";
import { chooseBucket, REPLAY_LIMITS, REPLAY_RAW_MAX_MS } from "@/lib/security/live/replay";
import { SLV_ACTOR_WINDOW_MS, SLV_MAX_EXECUTION_TIME, SLV_STORY_WINDOW_MS, SLV_WINDOW_MS } from "@/lib/security/live/shared";

const END = new Date("2026-11-19T12:00:00.000Z");
type Seen = { kind: "traces"; sql: string; params: Record<string, unknown> } | { kind: "collector"; sql: string; params?: Record<string, unknown> };

function recorder(traceRows: Record<string, unknown>[] = []) {
	const seen: Seen[] = [];
	const reader: LiveReader = {
		traces: async (_db, build) => {
			const { sql, params } = build("otel_traces");
			seen.push({ kind: "traces", sql, params });
			return traceRows;
		},
		collector: async (_db, sql, params) => {
			seen.push({ kind: "collector", sql, params });
			return [];
		},
	};
	return { seen, reader };
}

function expectSpanWindow(r: Extract<Seen, { kind: "traces" }>, maxMs: number) {
	expect(r.sql).toContain("Timestamp >= toDateTime64({start:UInt64}, 9)");
	expect(r.sql).toContain("Timestamp <= toDateTime64({end:UInt64}, 9)");
	const start = Number(r.params.start);
	const end = Number(r.params.end);
	expect(end).toBe(Math.ceil(END.getTime() / 1000));
	expect(end - start).toBeGreaterThan(0);
	expect(end - start).toBeLessThanOrEqual(maxMs / 1000);
}

function expectRaspWindow(sql: string, maxMs: number, db = "db_a") {
	expect(sql).toContain(tenantPredicate(db));
	// SHIELD: live map — a startup baseline finding is not traffic, so no live read counts it as an attack.
	expect(sql).toContain("attack != 'baseline'");
	const bounds = Array.from(sql.matchAll(/occurred_at (>=|<=) parseDateTime(?:64)?BestEffort\('([^']+)'/g)).map((x) => [x[1], Date.parse(`${x[2].replace(" ", "T")}Z`)] as const);
	const lower = bounds.find(([op]) => op === ">=");
	const upper = bounds.find(([op]) => op === "<=");
	expect(lower && upper).toBeTruthy();
	expect(upper![1] - lower![1]).toBeLessThanOrEqual(maxMs);
	expect(upper![1] - lower![1]).toBeGreaterThan(0);
}

beforeEach(() => {
	jest.clearAllMocks();
	clearCommandCenterCache();
});

describe("live security read budget", () => {
	it("holds the map to two aggregates over the last 5 minutes, each LIMITed", async () => {
		const { seen, reader } = recorder();
		await readLiveMap("db_a", END, reader);
		expect(seen).toHaveLength(2);
		const [edge, rasp] = [seen.find((s) => s.kind === "traces")!, seen.find((s) => s.kind === "collector")!];
		expectSpanWindow(edge as Extract<Seen, { kind: "traces" }>, SLV_WINDOW_MS);
		expect(edge.sql).toMatch(/GROUP BY[\s\S]*LIMIT \d+/);
		expect(edge.sql).not.toMatch(/ORDER BY Timestamp DESC/);
		expectRaspWindow(rasp.sql, SLV_WINDOW_MS);
		expect(rasp.sql).toMatch(/GROUP BY[\s\S]*LIMIT \d+/);
		expect(SLV_WINDOW_MS).toBeLessThanOrEqual(5 * 60_000);
	});

	it("holds the stream to LIMITed newest-first lists over the last 5 minutes", async () => {
		const { seen, reader } = recorder();
		await readStream("db_a", END, reader);
		expect(seen).toHaveLength(2);
		for (const s of seen) expect(s.sql).toMatch(/ORDER BY[^]*LIMIT 100\b/);
		expectSpanWindow(seen.find((s) => s.kind === "traces") as Extract<Seen, { kind: "traces" }>, SLV_WINDOW_MS);
		expectRaspWindow(seen.find((s) => s.kind === "collector")!.sql, SLV_WINDOW_MS);
		// Labels only: never the snippet or the input key.
		expect(seen.find((s) => s.kind === "collector")!.sql).not.toMatch(/snippet|input_key/);
	});

	it("holds a story to 15 minutes per minute, with every value bound as a parameter", async () => {
		const { seen, reader } = recorder();
		const sneaky = "x' OR 1=1 --";
		await readStory("db_a", { edge: { app: sneaky, route: "/login" }, rasp: { app: sneaky, route: "/login" }, agents: null }, END, false, reader);
		expect(seen).toHaveLength(2);
		for (const s of seen) {
			expect(s.sql).toMatch(/GROUP BY at ORDER BY at LIMIT 60/);
			expect(s.sql).not.toContain(sneaky);
		}
		expectSpanWindow(seen.find((s) => s.kind === "traces") as Extract<Seen, { kind: "traces" }>, SLV_STORY_WINDOW_MS);
		const rasp = seen.find((s) => s.kind === "collector")!;
		expectRaspWindow(rasp.sql, SLV_STORY_WINDOW_MS);
		expect(rasp.params).toEqual(expect.objectContaining({ f_app: sneaky, f_route: "/login" }));
	});

	it("holds the actor view to the last hour, LIMITed, and RASP to the actor's own traces", async () => {
		const { seen, reader } = recorder([{ trace_id: "t1", network: "203.0.113.0/24" }, { trace_id: "t2" }]);
		await readActor("db_a", "network", "203.0.113.0/24", END, reader);
		expect(seen).toHaveLength(2);
		const edge = seen.find((s) => s.kind === "traces") as Extract<Seen, { kind: "traces" }>;
		expectSpanWindow(edge, SLV_ACTOR_WINDOW_MS);
		expect(edge.sql).toMatch(/LIMIT 200\b/);
		expect(edge.params.actor).toBe("203.0.113.0/24");
		const rasp = seen.find((s) => s.kind === "collector")!;
		expectRaspWindow(rasp.sql, SLV_ACTOR_WINDOW_MS);
		expect(rasp.sql).toMatch(/has\(\{traces:Array\(String\)\}, trace_id\)[\s\S]*LIMIT 100\b/);
		expect(rasp.params).toEqual({ traces: ["t1", "t2"] });
		expect(SLV_ACTOR_WINDOW_MS).toBeLessThanOrEqual(3_600_000);
	});

	it("skips the RASP read when the actor sent nothing", async () => {
		const { seen, reader } = recorder([]);
		await readActor("db_a", "network", "203.0.113.0/24", END, reader);
		expect(seen.filter((s) => s.kind === "collector")).toHaveLength(0);
	});

	it("caps execution time on every read and goes through dataCollector", async () => {
		await readLiveMap("db_a", END);
		await readStream("db_a", END);
		expect(mockTraces).toHaveBeenCalledTimes(2);
		for (const call of mockTraces.mock.calls) expect((call[3] as { clickhouse_settings: { max_execution_time: number } }).clickhouse_settings.max_execution_time).toBeLessThanOrEqual(10);
		expect(mockCollector).toHaveBeenCalledTimes(2);
		for (const call of mockCollector.mock.calls) expect((call[0] as { clickhouse_settings: { max_execution_time: number } }).clickhouse_settings.max_execution_time).toBeLessThanOrEqual(10);
		expect(SLV_MAX_EXECUTION_TIME).toBeLessThanOrEqual(10);
	});

	it("serves N viewers of one environment from one set of reads", async () => {
		const now = () => END;
		await Promise.all(Array.from({ length: 25 }, () => cachedLiveMap("db_a", now)));
		await cachedLiveMap("db_a", now);
		expect(mockTraces).toHaveBeenCalledTimes(1);
		expect(mockCollector).toHaveBeenCalledTimes(1);
		// Another environment is its own read.
		await cachedLiveMap("db_b", now);
		expect(mockTraces).toHaveBeenCalledTimes(2);
	});

	it("reads the rules engine's route -> app record with the map, from Postgres only", async () => {
		const { seen, reader } = recorder();
		const raw = await readLiveMap("db_a", END, reader);
		expect(seen).toHaveLength(2);
		expect(raw.appRoutes).toEqual({ shop: ["shop-api"] });
		expect(mockPrisma.securityRuleSetVersion.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { databaseConfigId: "db_a" } }));
	});

	it("holds a node's detail to four LIMITed reads over 15 minutes, every value bound", async () => {
		const traceRows = [{ trace_id: "t1" }, { trace_id: "t2" }, { trace_id: "t1" }];
		const { seen, reader } = recorder(traceRows);
		const sneaky = "x' OR 1=1 --";
		await readDetail("db_a", { edge: { network: sneaky }, rasp: null, agents: null }, END, false, reader);
		expect(seen).toHaveLength(4);
		const traces = seen.filter((s) => s.kind === "traces") as Extract<Seen, { kind: "traces" }>[];
		expect(traces).toHaveLength(3);
		for (const t of traces) {
			expectSpanWindow(t, SLV_STORY_WINDOW_MS);
			expect(t.sql).not.toContain(sneaky);
		}
		expect(traces[0].params.f_network).toBe(sneaky);
		expect(traces[1].params.f_network).toBe(sneaky);
		expect(traces[0].sql).toMatch(/GROUP BY facet, value ORDER BY requests DESC, value LIMIT 8 BY facet LIMIT 200/);
		expect(traces[1].sql).toMatch(/ORDER BY Timestamp DESC LIMIT 15\b/);
		// The app's own server span in the same traces: the small side (15 trace ids) bound, then a LIMIT.
		const app = traces[2];
		expect(app.sql).toMatch(/has\(\{traces:Array\(String\)\}, TraceId\)[\s\S]*ORDER BY Timestamp DESC LIMIT 50\b/);
		expect(app.sql).toContain("ServiceName != {service:String}");
		expect(app.params.traces).toEqual(["t1", "t2"]);
		// User agents and sizes, never a body or a query string.
		expect(traces[0].sql).toContain("user_agent.original");
		expect(traces[1].sql).toContain("http.request.body.size");
		for (const t of traces) expect(t.sql).not.toMatch(/url\.query|http\.request\.body['"]\]/);
		const rasp = seen.find((s) => s.kind === "collector")!;
		expectRaspWindow(rasp.sql, SLV_STORY_WINDOW_MS);
		expect(rasp.sql).toMatch(/has\(\{traces:Array\(String\)\}, trace_id\)[\s\S]*LIMIT 50\b/);
		expect(rasp.params).toEqual({ traces: ["t1", "t2"] });
		expect(rasp.sql).not.toMatch(/snippet|input_key/);
	});

	it("matches an app's known Edge routes too, as a bound array", async () => {
		const { seen, reader } = recorder();
		await readDetail("db_a", { edge: { app: "shop" }, rasp: { app: "shop" }, agents: null }, END, false, reader);
		expect(seen).toHaveLength(3);
		for (const t of seen.filter((s) => s.kind === "traces") as Extract<Seen, { kind: "traces" }>[]) {
			expect(t.params.f_app_routes).toEqual(["shop-api"]);
			expect(t.sql).toContain("has({f_app_routes:Array(String)}");
		}
		expect(mockPrisma.raspSetting.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { databaseConfigId: "db_a", app: "shop" } }));
	});

	it("skips the RASP read for a client that sent nothing, and reads no ClickHouse for an agent", async () => {
		const { seen, reader } = recorder([]);
		await readDetail("db_a", { edge: { network: "203.0.113.0/24" }, rasp: null, agents: null }, END, false, reader);
		expect(seen.filter((s) => s.kind === "collector")).toHaveLength(0);
		const agent = recorder();
		await readDetail("db_a", { edge: null, rasp: null, agents: { agentId: "ag_1" } }, END, true, agent.reader);
		expect(agent.seen).toHaveLength(0);
		expect(mockPrisma.gatewayAction.findMany).toHaveBeenCalledWith(expect.objectContaining({ take: 200 }));
	});

	it("serves N viewers of one node's detail from one set of reads", async () => {
		const { seen, reader } = recorder();
		const now = () => END;
		const f = { edge: { instance: "edge-prod" }, rasp: null, agents: null };
		await Promise.all(Array.from({ length: 10 }, () => cachedDetail("db_a", "edge:edge-prod", f, false, now, reader)));
		// Facets, newest requests, the instance's firewall flows and its sampled IDS and DNS records; no traces, so no same-trace read.
		expect(seen.filter((s) => s.kind === "traces")).toHaveLength(4);
		const flows = seen.find((s) => s.sql.includes("'ids.flow', 'dns.query'")) as Extract<Seen, { kind: "traces" }>;
		expectSpanWindow(flows, SLV_STORY_WINDOW_MS);
		expect(flows.params.f_instance).toBe("edge-prod");
		expect(flows.sql).toMatch(/GROUP BY rule, inside, name, network, ip, protocol ORDER BY flows DESC LIMIT 100\b/);
		const netfw = seen.find((s) => s.sql.includes("netfw.flow")) as Extract<Seen, { kind: "traces" }>;
		expectSpanWindow(netfw, SLV_STORY_WINDOW_MS);
		expect(netfw.params.f_instance).toBe("edge-prod");
		expect(netfw.sql).toMatch(/GROUP BY network, ip, direction, protocol, port, decision ORDER BY flows DESC LIMIT 100\b/);
	});

	it("names an unresolved route's app from its own spans: two more bounded reads, small side first, kept 5 minutes", async () => {
		const seen: Seen[] = [];
		const reader: LiveReader = {
			traces: async (_db, build) => {
				const { sql, params } = build("otel_traces");
				seen.push({ kind: "traces", sql, params });
				if (sql.includes("GROUP BY network, country")) return [{ network: "n", country: "US", kind: "human", instance: "e", app: "orders-api", route: "orders-api", requests: 3 }];
				if (sql.includes("has({routes:Array(String)}")) return [{ trace_id: "t1", route: "orders-api" }, { trace_id: "t2", route: "orders-api" }];
				if (sql.includes("has({traces:Array(String)}, TraceId)")) return [{ trace_id: "t1", service: "orders" }, { trace_id: "t2", service: "orders" }];
				return [];
			},
			collector: async (_db, sql, params) => {
				seen.push({ kind: "collector", sql, params });
				return [];
			},
		};
		const raw = await readLiveMap("db_a", END, reader);
		expect(raw.traceApps).toEqual({ "orders-api": "orders" });
		const traces = seen.filter((s) => s.kind === "traces") as Extract<Seen, { kind: "traces" }>[];
		expect(traces).toHaveLength(3);
		const [small, app] = [traces[1], traces[2]];
		expectSpanWindow(small, SLV_WINDOW_MS);
		expectSpanWindow(app, SLV_WINDOW_MS);
		expect(small.params.routes).toEqual(["orders-api"]);
		expect(small.sql).toMatch(/ORDER BY Timestamp DESC LIMIT 200\b/);
		expect(app.params.traces).toEqual(["t1", "t2"]);
		expect(app.sql).toMatch(/LIMIT 200\b/);
		// The next map refresh reuses the route's app (kept 5 minutes).
		await readLiveMap("db_a", END, reader);
		expect(seen.filter((s) => s.kind === "traces")).toHaveLength(4);
		// A route the rules engine knows reads nothing more.
		const known = recorder([{ network: "n", country: "US", kind: "human", instance: "e", app: "shop-api", route: "shop-api", requests: 1 }]);
		await readLiveMap("db_a", END, known.reader);
		expect(known.seen).toHaveLength(2);
	});

	it("reaches ClickHouse from read.ts only", () => {
		const clickhouse = /dataCollector|queryScopedTracesSql|queryTracesSql|@clickhouse\/client|clickhouse-read|intelligenceDataCollector/;
		const root = path.join(__dirname, "../../../../");
		const dir = path.join(root, "lib/security/live");
		for (const file of fs.readdirSync(dir)) {
			if (file === "read.ts") continue;
			expect({ file, reaches: clickhouse.test(fs.readFileSync(path.join(dir, file), "utf8")) }).toEqual({ file, reaches: false });
		}
		for (const route of ["map", "stream", "story", "actor", "detail", "replay"]) {
			const file = `app/api/security/live/${route}/route.ts`;
			expect({ file, reaches: clickhouse.test(fs.readFileSync(path.join(root, file), "utf8")) }).toEqual({ file, reaches: false });
		}
	});

	// SHIELD: live map replay — one read per source for the whole window, bounded by it, per window size.
	describe("replay", () => {
		const WINDOWS: [string, number][] = [
			["15 minutes", 15 * 60_000],
			["1 hour", 3_600_000],
			["6 hours", 6 * 3_600_000],
			["24 hours", 86_400_000],
			["7 days", 7 * 86_400_000],
		];
		for (const [name, windowMs] of WINDOWS) {
			it(`holds a ${name} replay to bounded, LIMITed aggregates over the window`, async () => {
				const { seen, reader } = recorder();
				const window = { from: END.getTime() - windowMs, to: END.getTime() };
				const { bucketMs, frames } = chooseBucket(windowMs);
				const raw = await readReplay("db_a", window, bucketMs, reader, END.getTime());
				const raw_tier = windowMs <= REPLAY_RAW_MAX_MS;
				expect(raw.tier).toBe(raw_tier ? "raw" : "flagged");
				const traces = seen.filter((x) => x.kind === "traces") as Extract<Seen, { kind: "traces" }>[];
				const collector = seen.filter((x) => x.kind === "collector");
				// Raw tier: the Edge aggregate and RASP. Longer: plus Edge traffic per hour from the rollups.
				expect(seen).toHaveLength(raw_tier ? 2 : 3);
				expect(collector).toHaveLength(1);
				const edge = traces.find((t) => t.sql.includes("dense_rank()"))!;
				expectSpanWindow(edge, windowMs);
				expect(edge.params.r_step).toBe(bucketMs / 1000);
				expect(edge.sql).toMatch(/GROUP BY b, network, country, kind, instance, app, route, crawler, crawler_result\s+ORDER BY b, requests DESC LIMIT 80 BY b LIMIT 20000/);
				expect(edge.params.r_top).toBe(REPLAY_LIMITS.edgeTop);
				// Over an hour: flagged requests only, never every raw request.
				if (raw_tier) expect(edge.sql).not.toContain("has(Events.Name, 'shield360.edge.event')");
				else expect(edge.sql).toContain("has(Events.Name, 'shield360.edge.event')");
				expectRaspWindow(collector[0].sql, windowMs);
				expect(collector[0].sql).toMatch(/LIMIT 40 BY b LIMIT 6000/);
				expect(collector[0].params).toEqual({ r_start: Math.floor(window.from / 1000), r_step: bucketMs / 1000 });
				if (!raw_tier) {
					const rollup = traces.find((t) => t.sql.includes("shield360_trace_rollup_1h"))!;
					expect(rollup.sql).toMatch(/GROUP BY hour ORDER BY hour LIMIT 200/);
					expect(rollup.sql).not.toContain("otel_traces");
					expect(Number(rollup.params.h_to) - Number(rollup.params.h_from)).toBeLessThanOrEqual(windowMs / 1000 + 3600);
				}
				expect(frames).toBeLessThanOrEqual(360);
				// Postgres: bounded by the window and LIMITed.
				expect(mockPrisma.gatewayAction.findMany).toHaveBeenCalledWith(expect.objectContaining({ take: REPLAY_LIMITS.agentCalls, where: expect.objectContaining({ databaseConfigId: "db_a", createdAt: { gte: new Date(window.from), lte: END } }) }));
				expect(mockPrisma.responseAction.findMany).toHaveBeenCalledWith(expect.objectContaining({ take: REPLAY_LIMITS.responses }));
				expect(mockPrisma.securityRuleSetVersion.findMany).toHaveBeenCalledWith(expect.objectContaining({ take: REPLAY_LIMITS.ruleChanges }));
			});
		}

		it("caps execution time on replay reads too", async () => {
			await readReplay("db_a", { from: END.getTime() - 6 * 3_600_000, to: END.getTime() }, 300_000, undefined, END.getTime());
			expect(mockTraces).toHaveBeenCalledTimes(2);
			for (const call of mockTraces.mock.calls) expect((call[3] as { clickhouse_settings: { max_execution_time: number } }).clickhouse_settings.max_execution_time).toBeLessThanOrEqual(10);
			for (const call of mockCollector.mock.calls) expect((call[0] as { clickhouse_settings: { max_execution_time: number } }).clickhouse_settings.max_execution_time).toBeLessThanOrEqual(10);
		});

		it("never reads past now, and serves N viewers of one window and bucket from one set of reads", async () => {
			const { seen, reader } = recorder();
			const window = { from: END.getTime() - 15 * 60_000, to: END.getTime() + 10_000 };
			await Promise.all(Array.from({ length: 10 }, () => cachedReplay("db_a", window, 10_000, reader, END.getTime())));
			expect(seen).toHaveLength(2);
			const edge = seen.find((x) => x.kind === "traces") as Extract<Seen, { kind: "traces" }>;
			expect(Number(edge.params.end)).toBe(Math.ceil(END.getTime() / 1000));
			await cachedReplay("db_a", window, 60_000, reader, END.getTime());
			expect(seen).toHaveLength(4);
		});

		it("scopes a paused frame's detail to its exact range", async () => {
			const { seen, reader } = recorder([{ trace_id: "t1" }]);
			const range = { from: END.getTime() - 10_000, to: END.getTime() };
			await cachedDetailRange("db_a", "client:n", { edge: { network: "n" }, rasp: null, agents: null }, false, range, reader, END.getTime());
			const traces = seen.filter((x) => x.kind === "traces") as Extract<Seen, { kind: "traces" }>[];
			expect(traces.length).toBeGreaterThan(0);
			for (const t of traces) {
				expectSpanWindow(t, 10_000);
				expect(Number(t.params.start)).toBe(Math.floor(range.from / 1000));
			}
			expectRaspWindow(seen.find((x) => x.kind === "collector")!.sql, 10_000);
		});
	});
});
