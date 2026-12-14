/**
 * @jest-environment node
 *
 * SHIELD: code security — exposure-weighted priority v1. The score starts
 * from the severity and moves only with what was read; the reads are
 * tenant-scoped, bounded and short-windowed, and a signal that fails is
 * reported rather than guessed.
 */
jest.mock("@/lib/platform/common", () => ({ connectorDataCollector: jest.fn(), intelligenceDataCollector: jest.fn() }));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { edgeInstance: { findMany: jest.fn() } } }));

import prisma from "@/lib/prisma";
import { connectorDataCollector, intelligenceDataCollector } from "@/lib/platform/common";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { clearExposureCache, exposureQueries, priorityOf, readExposure, UNKNOWN_EXPOSURE } from "@/lib/security/code/exposure";

const vuln = { kind: "vulnerability", severity: "HIGH" as const, aiComponent: false, fixedVersion: null };
const exposure = (over = {}) => ({ live: false, attacks: 0, raspVulnerabilities: 0, behindEdge: false, ...over });
const own = connectorDataCollector as jest.Mock;
const shared = intelligenceDataCollector as jest.Mock;
const edges = (prisma as unknown as { edgeInstance: { findMany: jest.Mock } }).edgeInstance.findMany;
const NOW = new Date("2026-11-03T12:00:00Z");

describe("priorityOf", () => {
	it("starts from the severity when nothing is known", () => {
		expect(priorityOf({ ...vuln, severity: "CRITICAL" }, UNKNOWN_EXPOSURE)).toEqual({ priority: "P2", score: 70, factors: [] });
		expect(priorityOf({ ...vuln, severity: "LOW" })).toEqual({ priority: "P4", score: 10, factors: [] });
	});

	it("raises a live, attacked app and lowers one that is not running", () => {
		expect(priorityOf(vuln, exposure({ live: true, attacks: 4 }))).toEqual({ priority: "P1", score: 80, factors: ["live", "attacked"] });
		expect(priorityOf({ ...vuln, severity: "CRITICAL" }, exposure({ live: false }))).toMatchObject({ priority: "P2", score: 60 });
	});

	it("weighs AI components, runtime vulnerabilities and an available fix", () => {
		const p = priorityOf({ ...vuln, severity: "MEDIUM", aiComponent: true, fixedVersion: "1.2.3" }, exposure({ live: true, raspVulnerabilities: 2 }));
		expect(p).toEqual({ priority: "P2", score: 65, factors: ["live", "rasp_vulnerable", "ai_component", "fix_available"] });
	});

	it("credits Edge for vulnerabilities and checks but never for a secret", () => {
		expect(priorityOf(vuln, exposure({ live: true, behindEdge: true })).factors).toContain("behind_edge");
		expect(priorityOf({ ...vuln, kind: "secret" }, exposure({ live: true, behindEdge: true })).factors).not.toContain("behind_edge");
		expect(priorityOf({ ...vuln, kind: "misconfiguration", fixedVersion: "x" }, exposure()).factors).not.toContain("fix_available");
	});

	it("stays within 0 to 100", () => {
		expect(priorityOf({ ...vuln, severity: "CRITICAL", aiComponent: true, fixedVersion: "1" }, exposure({ live: true, attacks: 1, raspVulnerabilities: 1 })).score).toBe(100);
		expect(priorityOf({ ...vuln, severity: "LOW", kind: "misconfiguration" }, exposure({ behindEdge: true })).score).toBe(0);
	});
});

describe("exposureQueries", () => {
	it("binds the apps, keeps windows short and limits the rows", () => {
		const q = exposureQueries("cfg_a", NOW);
		expect(q.live).toContain("ServiceName IN {apps:Array(String)}");
		expect(q.live).toContain("2026-10-27");
		for (const sql of [q.attacks, q.raspVulnerabilities]) {
			expect(sql).toContain(tenantPredicate("cfg_a"));
			expect(sql).toContain("app IN {apps:Array(String)}");
			expect(sql).toMatch(/LIMIT \d+/);
		}
		expect(q.raspVulnerabilities).toContain("2026-10-04");
	});

	it("refuses a tenant id that is not one", () => {
		expect(() => exposureQueries("x' OR 1=1 --", NOW)).toThrow();
	});
});

describe("readExposure", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		clearExposureCache();
		own.mockResolvedValue({ data: [{ app: "orders" }], err: null });
		shared.mockImplementation(async ({ query }: { query: string }) => ({ data: query.includes("uniqExact") ? [{ app: "billing", n: "2" }] : [{ app: "orders", n: "7" }], err: null }));
		edges.mockResolvedValue([{ routes: [{ name: "orders", ai: false }, { name: "billing", ai: true }] }]);
	});

	it("reads each signal once for all the apps, scoped to the tenant", async () => {
		const read = await readExposure("cfg_a", ["orders", "billing", "orders"], NOW);
		expect(read.unavailable).toEqual([]);
		expect(read.byApp.orders).toEqual({ live: true, attacks: 7, raspVulnerabilities: 0, behindEdge: true });
		// An AI route does not route the app's own traffic.
		expect(read.byApp.billing).toEqual({ live: false, attacks: 0, raspVulnerabilities: 2, behindEdge: false });
		expect(own).toHaveBeenCalledTimes(1);
		expect(own.mock.calls[0][0].query_params).toEqual({ apps: ["billing", "orders"] });
		expect(own.mock.calls[0][0].clickhouse_settings).toMatchObject({ readonly: "1", max_execution_time: 10 });
		expect(own.mock.calls[0][2]).toBe("cfg_a");
		expect(edges.mock.calls[0][0].where).toMatchObject({ databaseConfigId: "cfg_a" });
	});

	it("names a signal that failed and leaves it unknown", async () => {
		own.mockResolvedValue({ data: null, err: "Code: 159. TIMEOUT_EXCEEDED" });
		const read = await readExposure("cfg_a", ["orders"], NOW);
		expect(read.unavailable).toEqual(["live"]);
		expect(read.byApp.orders.live).toBeNull();
	});

	it("treats a table not created yet as no activity", async () => {
		shared.mockResolvedValue({ data: null, err: "Unknown table expression identifier 'shield360_rasp_events'" });
		const read = await readExposure("cfg_a", ["orders"], NOW);
		expect(read.unavailable).toEqual([]);
		expect(read.byApp.orders.attacks).toBe(0);
	});

	it("keeps a complete read for a few minutes", async () => {
		await readExposure("cfg_a", ["orders"], NOW);
		await readExposure("cfg_a", ["orders"], new Date(NOW.getTime() + 60_000));
		expect(own).toHaveBeenCalledTimes(1);
		await readExposure("cfg_b", ["orders"], NOW);
		expect(own).toHaveBeenCalledTimes(2);
	});

	it("reads nothing without apps", async () => {
		expect(await readExposure("cfg_a", [], NOW)).toEqual({ byApp: {}, unavailable: [] });
		expect(own).not.toHaveBeenCalled();
	});
});
