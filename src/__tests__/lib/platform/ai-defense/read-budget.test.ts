/**
 * @jest-environment node
 *
 * SHIELD: AI Defense command center — the read budget. Prod ClickHouse is
 * small and saturated by ingest, so every ClickHouse read in this feature:
 *   - covers at most the last hour of raw events (Timestamp bound on spans,
 *     occurred_at bound on the RASP table), and names this environment;
 *   - is an aggregate (GROUP BY) with a fixed or LIMITed number of rows;
 *   - runs with max_execution_time 10 or less;
 *   - goes through dataCollector, so query_log names its caller.
 * And no other file of the feature reaches ClickHouse at all.
 */

import fs from "fs";
import path from "path";

const mockCollector = jest.fn(async (..._a: unknown[]) => ({ data: [] as unknown[] }));
const mockTraces = jest.fn(async (..._a: unknown[]) => ({ data: [] as unknown[] }));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: (...a: unknown[]) => mockCollector(...a) }));
jest.mock("@/lib/platform/traces/clickhouse-read", () => ({ traceReadScope: jest.fn(async () => ({ table: "otel_traces", where: "1 = 1" })), queryScopedTracesSql: (...a: unknown[]) => mockTraces(...a) }));

import { AID_CH_BOUND, readAidTraffic, type AidTrafficReader } from "@/lib/platform/ai-defense/read";
import { tenantPredicate } from "@/lib/platform/collector/tenant";

const END = new Date("2026-11-19T12:00:00.000Z");
const HOUR_S = 3600;

type Recorded = { kind: "traces"; sql: string; params: Record<string, unknown> } | { kind: "collector"; sql: string };

async function record(): Promise<Recorded[]> {
	const seen: Recorded[] = [];
	const reader: AidTrafficReader = {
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
	await readAidTraffic("db_a", END, reader);
	return seen;
}

describe("AI Defense read budget", () => {
	it("holds every span read to the last hour, as an aggregate", async () => {
		const reads = (await record()).filter((r) => r.kind === "traces") as Extract<Recorded, { kind: "traces" }>[];
		// Four traffic reads, and where attacks were caught (protection triangle).
		expect(reads).toHaveLength(5);
		for (const r of reads) {
			expect(r.sql).toContain("Timestamp >= toDateTime64({start:UInt64}, 9)");
			expect(r.sql).toContain("Timestamp <= toDateTime64({end:UInt64}, 9)");
			const start = Number(r.params.start);
			const end = Number(r.params.end);
			expect(end).toBe(Math.ceil(END.getTime() / 1000));
			expect(end - start).toBeLessThanOrEqual(HOUR_S);
			expect(end - start).toBeGreaterThan(0);
			expect(r.sql).toMatch(/GROUP BY/);
			// Never a row-per-event read: no list of raw events.
			expect(r.sql).not.toMatch(/ORDER BY ev_ts DESC/);
		}
	});

	it("holds the RASP read to the last hour of this environment, LIMITed", async () => {
		const reads = (await record()).filter((r) => r.kind === "collector");
		expect(reads).toHaveLength(1);
		const sql = reads[0].sql;
		expect(sql).toContain(tenantPredicate("db_a"));
		const bounds = Array.from(sql.matchAll(/occurred_at (>=|<=) parseDateTime(?:64)?BestEffort\('([^']+)'/g)).map((x) => [x[1], Date.parse(x[2].replace(" ", "T") + (/[zZ]$/.test(x[2]) ? "" : "Z"))] as const);
		const lower = bounds.find(([op]) => op === ">=");
		const upper = bounds.find(([op]) => op === "<=");
		expect(lower && upper).toBeTruthy();
		expect(upper![1] - lower![1]).toBeLessThanOrEqual(AID_CH_BOUND.windowMs);
		expect(sql).toMatch(/GROUP BY[\s\S]*LIMIT \d+/);
	});

	it("caps execution time on every read and goes through dataCollector", async () => {
		await readAidTraffic("db_a", END);
		expect(mockTraces).toHaveBeenCalledTimes(5);
		for (const call of mockTraces.mock.calls) {
			const options = call[3] as { clickhouse_settings?: { max_execution_time?: number } };
			expect(options.clickhouse_settings?.max_execution_time).toBeLessThanOrEqual(10);
		}
		expect(mockCollector).toHaveBeenCalledTimes(1);
		const params = mockCollector.mock.calls[0][0] as { clickhouse_settings?: { max_execution_time?: number } };
		expect(params.clickhouse_settings?.max_execution_time).toBeLessThanOrEqual(10);
		expect(AID_CH_BOUND.maxExecutionTime).toBeLessThanOrEqual(10);
		expect(AID_CH_BOUND.windowMs).toBeLessThanOrEqual(3_600_000);
	});

	it("reaches ClickHouse from read.ts only", () => {
		const dir = path.join(__dirname, "../../../../lib/platform/ai-defense");
		const clickhouse = /dataCollector|queryScopedTracesSql|queryTracesSql|@clickhouse\/client|clickhouse-read|intelligenceDataCollector/;
		for (const file of fs.readdirSync(dir)) {
			const text = fs.readFileSync(path.join(dir, file), "utf8");
			if (file === "read.ts") continue;
			expect({ file, reaches: clickhouse.test(text) }).toEqual({ file, reaches: false });
		}
		for (const route of ["app/api/security/ai-defense/route.ts", "app/api/security/ai-defense/actor/route.ts"]) {
			const text = fs.readFileSync(path.join(__dirname, "../../../../", route), "utf8");
			expect({ route, reaches: clickhouse.test(text) }).toEqual({ route, reaches: false });
		}
	});
});
