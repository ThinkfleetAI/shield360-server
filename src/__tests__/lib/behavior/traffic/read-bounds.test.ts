/**
 * @jest-environment node
 *
 * SHIELD: behavior learning — every ClickHouse read the traffic learner makes
 * is bounded (lib/behavior/traffic/sql.ts). Prod ClickHouse is small and busy
 * with ingest, so each read must be:
 *
 *   time-bounded   a WHERE on both ends of a window, raw spans at most
 *                  READ_LIMITS.rawWindowMs, rollups at most rollupDays;
 *                  anything wider is refused before it is built
 *   LIMITed        a bound LIMIT parameter, at or under its cap
 *   capped         readonly, max_execution_time, max_rows_to_read with
 *                  read_overflow_mode=throw, on the wire to ClickHouse
 *   parameterized  bound parameters only, nothing interpolated
 *
 * and no read in lib/behavior/traffic may bypass these builders.
 */
import fs from "fs";
import path from "path";

const query = jest.fn();
jest.mock("@/lib/db-config", () => ({ getDBConfigByIdForBackground: jest.fn(async ({ id }: { id: string }) => (id === "cfg_a" ? { id: "cfg_a", username: "tenant" } : null)) }));
jest.mock("@/lib/tenancy/background-credentials", () => ({ backgroundConfigFor: jest.fn(async (c: Record<string, unknown>) => ({ ...c, username: "tenant_bg" })) }));
jest.mock("@/lib/tenancy/read-credentials", () => ({ readerConfigFor: jest.fn(async (c: Record<string, unknown>) => ({ ...c, username: "tenant_ro" })) }));
const pool = { acquire: jest.fn(async () => ({ query })), release: jest.fn() };
jest.mock("@/lib/platform/clickhouse/clickhouse-client", () => ({ __esModule: true, default: jest.fn(() => pool) }));
jest.mock("@/lib/platform/common", () => ({ connectorDataCollector: jest.fn(async () => ({ err: null })) }));

import { liveTenantIO } from "@/lib/behavior/clickhouse";
import { DAY_MS, HOUR_MS } from "@/lib/behavior/traffic/shared";
import * as sql from "@/lib/behavior/traffic/sql";
import { READ_LIMITS, READ_SETTINGS, ReadBoundError, type Sql, type Window } from "@/lib/behavior/traffic/sql";

const TRAFFIC_DIR = path.join(__dirname, "../../../../lib/behavior/traffic");
const source = (file: string) => fs.readFileSync(path.join(TRAFFIC_DIR, file), "utf8");

const T = Date.UTC(2026, 10, 16, 12, 0, 0);
/** Every exported query builder of sql.ts, found by name so a new one is covered without editing this file. */
const builders = Object.entries(sql).filter(([name, v]) => typeof v === "function" && /Query$/.test(name)) as [string, (w: Window) => Sql][];
const RAW = ["edgeQuery", "sequenceQuery", "agentQuery"];
const ROLLUP = ["rollupQuery"];
/** The cap each builder's LIMIT parameter is held to. */
const LIMIT_CAP: Record<string, number> = { edgeQuery: READ_LIMITS.edgeGroups, sequenceQuery: READ_LIMITS.sequenceClients, agentQuery: READ_LIMITS.agentTraces, rollupQuery: READ_LIMITS.rollupRows };
const windowFor = (name: string): Window => (ROLLUP.includes(name) ? { from: T - 3 * HOUR_MS, to: T } : { from: T - 10 * 60_000, to: T });

beforeEach(() => {
	jest.clearAllMocks();
	query.mockResolvedValue({ json: async () => [] });
});

describe("the builders", () => {
	it("are the ones this test knows, each classed raw or rollup", () => {
		expect(builders.map(([n]) => n).sort()).toEqual([...RAW, ...ROLLUP].sort());
		for (const [name, build] of builders) expect(build(windowFor(name)).kind).toBe(ROLLUP.includes(name) ? "rollup" : "raw");
	});

	it.each(builders)("%s is time-bounded on both ends of its window", (name, build) => {
		const q = build(windowFor(name));
		const where = q.sql.slice(q.sql.indexOf("WHERE"));
		expect(q.sql).toContain("WHERE");
		if (q.kind === "raw") {
			expect(where).toMatch(/Timestamp >= fromUnixTimestamp64Milli\(\{from:Int64\}\)/);
			expect(where).toMatch(/Timestamp < fromUnixTimestamp64Milli\(\{to:Int64\}\)/);
			expect(Number(q.params.to) - Number(q.params.from)).toBeLessThanOrEqual(READ_LIMITS.rawWindowMs);
			expect(q.windowMs).toBeLessThanOrEqual(READ_LIMITS.rawWindowMs);
		} else {
			expect(where).toMatch(/hour >= toDateTime\(\{from:UInt32\}/);
			expect(where).toMatch(/hour < toDateTime\(\{to:UInt32\}/);
			expect((Number(q.params.to) - Number(q.params.from)) * 1000).toBeLessThanOrEqual(READ_LIMITS.rollupDays * DAY_MS);
		}
		expect(Number(q.params.to)).toBeGreaterThan(Number(q.params.from));
	});

	it.each(builders)("%s ends in a bound LIMIT at or under its cap", (name, build) => {
		const q = build(windowFor(name));
		expect(q.sql.trimEnd()).toMatch(/\nLIMIT \{limit:UInt32\}$/);
		expect(typeof q.params.limit).toBe("number");
		expect(q.params.limit).toBeGreaterThan(0);
		expect(q.params.limit).toBeLessThanOrEqual(LIMIT_CAP[name]);
	});

	it.each(builders)("%s uses bound parameters only: every placeholder has a value and nothing from the window is spliced in", (name, build) => {
		const w = windowFor(name);
		const q = build(w);
		const placeholders = Array.from(q.sql.matchAll(/\{(\w+):\w+\}/g), (m) => m[1]);
		for (const p of placeholders) expect(q.params).toHaveProperty(p);
		expect(q.sql).not.toContain(String(w.from));
		expect(q.sql).not.toContain(String(w.to));
	});

	it.each(RAW)("%s refuses a raw window that is empty, backwards or longer than the bound", (name) => {
		const build = (sql as unknown as Record<string, (w: Window) => Sql>)[name];
		expect(() => build({ from: T, to: T })).toThrow(ReadBoundError);
		expect(() => build({ from: T, to: T - 1 })).toThrow(ReadBoundError);
		expect(() => build({ from: T - READ_LIMITS.rawWindowMs - 1, to: T })).toThrow(ReadBoundError);
		expect(() => build({ from: T - READ_LIMITS.rawWindowMs, to: T })).not.toThrow();
	});

	it("rollupQuery refuses an empty window or one past rollupDays", () => {
		expect(() => sql.rollupQuery({ from: T, to: T + 60_000 })).toThrow(ReadBoundError);
		expect(() => sql.rollupQuery({ from: T - READ_LIMITS.rollupDays * DAY_MS - HOUR_MS, to: T })).toThrow(ReadBoundError);
		expect(() => sql.rollupQuery({ from: T - READ_LIMITS.rollupDays * DAY_MS, to: T })).not.toThrow();
	});
});

describe("the read settings", () => {
	it("are readonly, stopped by max_execution_time and refuse an overflow rather than truncate", () => {
		expect(READ_SETTINGS.readonly).toBe("1");
		expect(READ_SETTINGS.max_execution_time).toBe(READ_LIMITS.maxExecutionTimeSeconds);
		expect(READ_SETTINGS.max_execution_time).toBeGreaterThan(0);
		expect(READ_SETTINGS.max_execution_time).toBeLessThanOrEqual(30);
		expect(Number(READ_SETTINGS.max_rows_to_read)).toBe(READ_LIMITS.maxRowsToRead);
		expect(READ_SETTINGS.read_overflow_mode).toBe("throw");
	});

	it("reach ClickHouse on every read of the learner's IO, which stops at the run's query budget", async () => {
		const io = await liveTenantIO("cfg_a", new AbortController().signal, READ_LIMITS.queriesPerRun, READ_SETTINGS);
		for (const [name, build] of builders) {
			const q = build(windowFor(name));
			await io.read(q.sql, q.params);
		}
		expect(query).toHaveBeenCalledTimes(builders.length);
		for (const [args] of query.mock.calls) expect(args.clickhouse_settings).toEqual(READ_SETTINGS);
		for (let i = builders.length; i < READ_LIMITS.queriesPerRun; i++) await io.read("SELECT 1");
		await expect(io.read("SELECT 1")).rejects.toThrow();
		expect(query).toHaveBeenCalledTimes(READ_LIMITS.queriesPerRun);
	});

	it("the scheduled run opens the learner's IO with these settings and budget", () => {
		expect(source("live.ts")).toMatch(/liveTenantIO\(\s*env\.databaseConfigId,\s*signal,\s*READ_LIMITS\.queriesPerRun,\s*READ_SETTINGS\s*\)/);
	});
});

describe("no read bypasses the builders", () => {
	const files = fs.readdirSync(TRAFFIC_DIR).filter((f) => f.endsWith(".ts"));

	it("the learner reads only through read(io, <builder>(…))", () => {
		const learn = source("learn.ts");
		const calls = Array.from(learn.matchAll(/\bread\(deps\.io, (\w+)\(/g), (m) => m[1]);
		expect(calls.length).toBeGreaterThan(0);
		for (const name of calls) expect(builders.map(([n]) => n)).toContain(name);
		// The helper is the one place io.read is called, and it takes a built Sql.
		expect(learn).toMatch(/async function read\(io: TenantIO, q: Sql\)/);
		expect(learn.match(/\bio\.read\(/g)).toHaveLength(1);
	});

	it.each(files)("%s makes no ClickHouse read of its own", (file) => {
		const text = source(file);
		const direct = (text.match(/\.(read|readCollector)\(|\bclient\.query\(|createClickhousePool|getClickhouse|connectorDataCollector\([^)]*"(query|read)"/g) ?? []).length;
		expect(direct).toBe(file === "learn.ts" ? 1 : 0);
	});
});
