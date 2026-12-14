/**
 * @jest-environment node
 *
 * SHIELD: virtual patching — effectiveness, the scheduled step: per
 * environment with protections in force, one Edge read and one RASP read
 * (the tenant's own), a row per protection and day upserted; a source that
 * cannot be read writes nothing for its protections (never zeros); a missing
 * table is no attempts yet; one environment failing does not stop the rest.
 */
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn() }));
jest.mock("@/lib/platform/traces/clickhouse-read", () => ({ traceReadScope: jest.fn(async () => ({ table: "env.otel_traces", where: "1 = 1" })), queryScopedTracesSql: jest.fn() }));
jest.mock("@/lib/security/patch-feed/exposure-read", () => ({ readExposures: jest.fn() }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { virtualPatchProtection: { findMany: jest.fn() }, virtualPatchProtectionStat: { upsert: jest.fn(async () => ({})), findMany: jest.fn(async () => []) } } }));

import prisma from "@/lib/prisma";
import { intelligenceDataCollector } from "@/lib/platform/common";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { queryScopedTracesSql } from "@/lib/platform/traces/clickhouse-read";
import { readExposures } from "@/lib/security/patch-feed/exposure-read";
import { recordStatsForAll, recordStatsForEnvironment } from "@/lib/security/patch-feed/effectiveness-run";
import { readAttempts } from "@/lib/security/patch-feed/effectiveness-read";

const NOW = new Date("2026-11-25T12:00:00Z");
const EXPOSURE = {
	advisory: "CVE-2025-29927",
	protections: { edge: [{ id: "next-mw", ruleIds: [88000001], messages: [] }], sdk: [{ id: "vp.next", title: "", severity: "high", matches: [] }] },
	generic: { sdk: ["ssrf"], edge: [] },
};
const RECORDS = [
	{ id: "p1", advisory: "CVE-2025-29927", asset: "shop", layer: "edge" },
	{ id: "p2", advisory: "CVE-2025-29927", asset: "shop", layer: "sdk" },
	{ id: "p3", advisory: "CVE-2025-29927", asset: "api", layer: "sdk_class" },
];
const upserts = () => (prisma.virtualPatchProtectionStat.upsert as jest.Mock).mock.calls.map(([a]) => a);

beforeEach(() => {
	jest.clearAllMocks();
	(prisma.virtualPatchProtection.findMany as jest.Mock).mockResolvedValue(RECORDS);
	(readExposures as jest.Mock).mockResolvedValue({ exposures: [EXPOSURE], unavailable: [] });
	(queryScopedTracesSql as jest.Mock).mockResolvedValue({ data: [{ day: "2026-11-25", p: 1, monitored: 2, blocked: 5, clients: 3 }] });
	(intelligenceDataCollector as jest.Mock).mockResolvedValue({ data: [{ day: "2026-11-24", p: 2, monitored: 4, blocked: 0 }] });
});

describe("recordStatsForEnvironment", () => {
	it("writes yesterday and today for every protection from one Edge read and one tenant-scoped RASP read", async () => {
		const result = await recordStatsForEnvironment("cfg_a", NOW);
		expect(result).toEqual({ databaseConfigId: "cfg_a", written: 6, unavailable: [] });
		expect(prisma.virtualPatchProtection.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ databaseConfigId: "cfg_a", retiredAt: null }) }));
		expect(queryScopedTracesSql).toHaveBeenCalledTimes(1);
		expect((queryScopedTracesSql as jest.Mock).mock.calls[0][0]).toContain("FROM env.otel_traces");
		expect((queryScopedTracesSql as jest.Mock).mock.calls[0][2]).toBe("cfg_a");
		expect(intelligenceDataCollector).toHaveBeenCalledTimes(1);
		const [query, , tenant] = (intelligenceDataCollector as jest.Mock).mock.calls[0];
		expect(tenant).toBe("cfg_a");
		expect(query.query).toContain(tenantPredicate("cfg_a"));
		expect(upserts()).toContainEqual({
			where: { protectionId_day: { protectionId: "p1", day: new Date("2026-11-25T00:00:00Z") } },
			create: { databaseConfigId: "cfg_a", protectionId: "p1", advisory: "CVE-2025-29927", asset: "shop", layer: "edge", basis: "rule", day: new Date("2026-11-25T00:00:00Z"), monitored: 2, blocked: 5, clients: 3 },
			update: { monitored: 2, blocked: 5, clients: 3 },
		});
		expect(upserts()).toContainEqual(expect.objectContaining({ where: { protectionId_day: { protectionId: "p3", day: new Date("2026-11-24T00:00:00Z") } }, update: { monitored: 4, blocked: 0, clients: null } }));
		expect(upserts().find((u) => u.create.protectionId === "p3").create.basis).toBe("class");
		expect(upserts().find((u) => u.create.protectionId === "p2" && u.create.day.getTime() === Date.parse("2026-11-24T00:00:00Z")).update).toEqual({ monitored: 0, blocked: 0, clients: null });
	});

	it("writes nothing for a source that cannot be read, and treats a missing table as no attempts", async () => {
		(queryScopedTracesSql as jest.Mock).mockResolvedValue({ err: "timeout" });
		const result = await recordStatsForEnvironment("cfg_a", NOW);
		expect(result.unavailable).toEqual(["edge"]);
		expect(upserts().some((u) => u.create.protectionId === "p1")).toBe(false);
		expect(result.written).toBe(4);
		jest.clearAllMocks();
		(prisma.virtualPatchProtection.findMany as jest.Mock).mockResolvedValue(RECORDS);
		(queryScopedTracesSql as jest.Mock).mockResolvedValue({ data: [] });
		(intelligenceDataCollector as jest.Mock).mockResolvedValue({ err: { code: 60, message: "Table shield360_rasp_events does not exist" } });
		const missing = await recordStatsForEnvironment("cfg_a", NOW);
		expect(missing.unavailable).toEqual([]);
		expect(missing.written).toBe(6);
	});

	it("skips an environment with no protections, or none with rules to count by", async () => {
		(prisma.virtualPatchProtection.findMany as jest.Mock).mockResolvedValue([]);
		expect(await recordStatsForEnvironment("cfg_a", NOW)).toMatchObject({ skipped: "no_records", written: 0 });
		expect(readExposures).not.toHaveBeenCalled();
		(prisma.virtualPatchProtection.findMany as jest.Mock).mockResolvedValue(RECORDS);
		(readExposures as jest.Mock).mockResolvedValue({ exposures: [], unavailable: [] });
		expect(await recordStatsForEnvironment("cfg_a", NOW)).toMatchObject({ skipped: "no_targets" });
		expect(queryScopedTracesSql).not.toHaveBeenCalled();
		expect(intelligenceDataCollector).not.toHaveBeenCalled();
	});
});

describe("recordStatsForAll", () => {
	it("runs environments one after another; one failing does not stop the rest", async () => {
		(prisma.virtualPatchProtection.findMany as jest.Mock).mockImplementation(async (args: { distinct?: string[]; where: { databaseConfigId?: string } }) =>
			args.distinct ? [{ databaseConfigId: "cfg_bad" }, { databaseConfigId: "cfg_a" }, { databaseConfigId: "not valid!" }] : args.where.databaseConfigId === "cfg_bad" ? Promise.reject(new Error("db")) : RECORDS
		);
		expect(await recordStatsForAll(NOW)).toEqual({ environments: 2, written: 6, failed: 1 });
	});
});

describe("readAttempts", () => {
	it("reads the last 30 days of the given environment only", async () => {
		await readAttempts("cfg_a", NOW);
		const args = (prisma.virtualPatchProtectionStat.findMany as jest.Mock).mock.calls[0][0];
		expect(args.where).toEqual({ databaseConfigId: "cfg_a", day: { gte: new Date("2026-10-27T00:00:00Z") } });
		expect(args.take).toBeGreaterThan(0);
	});
});
