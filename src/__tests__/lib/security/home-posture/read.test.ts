// SHIELD: home posture — the reads: every query names the caller's
// environment, a part outside the role is not read, and one failing read
// leaves only its own numbers unknown.

jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		ingestUsageDay: { aggregate: jest.fn() },
		hostDetection: { count: jest.fn() },
		responseAction: { groupBy: jest.fn() },
		virtualPatchProtectionStat: { aggregate: jest.fn() },
		alertEvent: { count: jest.fn(), groupBy: jest.fn() },
		managedFinding: { count: jest.fn() },
		hostAgent: { findMany: jest.fn() },
		databaseConfig: { findUnique: jest.fn() },
		connectorInstance: { findMany: jest.fn() },
		collectorDevice: { findMany: jest.fn() },
	},
}));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn() }));
jest.mock("@/lib/application-security/read", () => ({ knownAppsQuery: () => "SELECT known apps" }));
jest.mock("@/lib/security/code/exposure", () => ({ edgeRoutedApps: jest.fn() }));
jest.mock("@/lib/platform/edge/store", () => ({ listEdgeInstances: jest.fn() }));
jest.mock("@/lib/security/patch-feed/exposure-read", () => ({ readExposures: jest.fn(), componentsUnavailable: (u: string[]) => u.includes("components") }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import prisma from "@/lib/prisma";
import { intelligenceDataCollector } from "@/lib/platform/common";
import { clearCommandCenterCache } from "@/lib/platform/command-center/cache";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { edgeRoutedApps } from "@/lib/security/code/exposure";
import { listEdgeInstances } from "@/lib/platform/edge/store";
import { readExposures } from "@/lib/security/patch-feed/exposure-read";
import { FULL_ACCESS, raspTotalsQuery, readSecurityScores, readTelemetryHealth, readWorkFunnel, sdkLastSeenQueries } from "@/lib/security/home-posture/read";

const p = prisma as unknown as Record<string, Record<string, jest.Mock>>;
const ch = intelligenceDataCollector as jest.Mock;
const ENV = { organisationId: "org_a", projectId: "proj_a", databaseConfigId: "db_a" };
const NOW = new Date("2026-12-01T12:00:00.000Z");
const WINDOW = { start: new Date("2026-11-24T12:00:00.000Z"), end: NOW };

beforeEach(() => {
	jest.clearAllMocks();
	clearCommandCenterCache();
	p.ingestUsageDay.aggregate.mockResolvedValue({ _sum: { received: BigInt(5000) } });
	p.hostDetection.count.mockResolvedValue(4);
	p.responseAction.groupBy.mockResolvedValue([
		{ outcome: "blocked", _count: { _all: 3 } },
		{ outcome: "challenged", _count: { _all: 1 } },
		{ outcome: "alerted", _count: { _all: 2 } },
		{ outcome: "skipped", _count: { _all: 9 } },
	]);
	p.virtualPatchProtectionStat.aggregate.mockResolvedValue({ _sum: { blocked: 7 } });
	p.alertEvent.count.mockResolvedValueOnce(10).mockResolvedValueOnce(8).mockResolvedValueOnce(2);
	p.managedFinding.count.mockResolvedValue(1);
	ch.mockImplementation(async ({ query }: { query: string }) => {
		if (query.includes("shield360_rasp_events")) return { data: [{ events: "40", blocked: "12" }] };
		if (query === "SELECT known apps") return { data: [{ app: "shop" }, { app: "api" }] };
		if (query.includes("shield360_rasp_components")) return { data: [{ app: "shop", last: "2026-12-01 11:50:00.000" }] };
		if (query.includes("shield360_guard_heartbeats")) return { data: [{ app: "old", last: "2026-11-28 11:50:00.000" }] };
		return { data: [] };
	});
});

describe("queries", () => {
	it("carry the tenant predicate and the window", () => {
		const q = raspTotalsQuery("db_a", WINDOW.start, WINDOW.end);
		expect(q).toContain(tenantPredicate("db_a"));
		expect(q).toContain("2026-11-24 12:00:00");
		const s = sdkLastSeenQueries("db_a", NOW);
		expect(s.components).toContain(tenantPredicate("db_a"));
		expect(s.guards).toContain(tenantPredicate("db_a"));
		expect(s.components).toContain("LIMIT");
	});
});

describe("readWorkFunnel", () => {
	it("counts each stage from the environment's own records", async () => {
		const f = await readWorkFunnel(ENV, WINDOW, FULL_ACCESS);
		expect(f.observed).toBe(5000);
		expect(f.events).toEqual({ total: 40 + 4 + 6, rasp: 40, host: 4, edge: 6 });
		expect(f.detections).toBe(10);
		expect(f.triaged).toBe(8);
		expect(f.escalated).toEqual({ total: 3, alerts: 2, findings: 1 });
		expect(f.prevented).toEqual({ edge: 4, sdk: 12, virtualPatches: 7 });
		for (const call of [...p.hostDetection.count.mock.calls, ...p.responseAction.groupBy.mock.calls]) expect(call[0].where.databaseConfigId).toBe("db_a");
		const alertWhere = p.alertEvent.count.mock.calls[0][0].where;
		expect(alertWhere.organisationId).toBe("org_a");
		expect(JSON.stringify(alertWhere)).toContain("db_a");
		expect(p.managedFinding.count.mock.calls[0][0].where.organisationId).toBe("org_a");
	});

	it("does not read alerts or findings outside the role", async () => {
		const f = await readWorkFunnel(ENV, WINDOW, { alerts: false, findings: false, fleet: true, connectors: true });
		expect(p.alertEvent.count).not.toHaveBeenCalled();
		expect(p.managedFinding.count).not.toHaveBeenCalled();
		expect(f.detections).toBeNull();
		expect(f.restricted).toEqual(["alerts", "findings"]);
	});

	it("leaves a failed read unknown, not zero", async () => {
		ch.mockResolvedValue({ err: "boom" });
		const f = await readWorkFunnel(ENV, WINDOW, FULL_ACCESS);
		expect(f.prevented.sdk).toBeNull();
		expect(f.events?.rasp).toBeNull();
		expect(f.events?.total).toBe(10);
		expect(f.unavailable).toContain("rasp");
	});
});

describe("readSecurityScores and readTelemetryHealth", () => {
	beforeEach(() => {
		(edgeRoutedApps as jest.Mock).mockResolvedValue(new Set(["api"]));
		p.hostAgent.findMany.mockResolvedValue([{ lastHeartbeatAt: new Date(NOW.getTime() - 60_000), sensor: "ebpf" }, { lastHeartbeatAt: null, sensor: "none" }]);
		p.databaseConfig.findUnique.mockResolvedValue({ environment: "production" });
		p.connectorInstance.findMany.mockResolvedValue([{ status: "active" }]);
		p.alertEvent.groupBy.mockResolvedValue([{ severity: "critical", _count: { _all: 1 } }]);
		p.alertEvent.count.mockReset().mockResolvedValue(0);
		(readExposures as jest.Mock).mockResolvedValue({ unavailable: [], exposures: [{ severity: "high", kev: null, epss: null, coverage: "upgrade", resolved: false }, { severity: "critical", resolved: true }] });
		(listEdgeInstances as jest.Mock).mockResolvedValue([
			{ status: "active", lastSeenAt: new Date(NOW.getTime() - 60_000).toISOString(), health: "ok" },
			{ status: "revoked", lastSeenAt: null, health: "unknown" },
		]);
		p.collectorDevice.findMany.mockResolvedValue([{ lastSeenAt: NOW }]);
	});

	it("scores coverage and risk from the environment's fleet and open CVEs", async () => {
		const s = await readSecurityScores(ENV, FULL_ACCESS, NOW);
		expect(s.coverage.layers.find((l) => l.id === "edge")).toMatchObject({ covered: 1, total: 2 });
		expect(s.coverage.layers.find((l) => l.id === "sdk")).toMatchObject({ covered: 1, total: 2 });
		expect(s.coverage.layers.find((l) => l.id === "host")).toMatchObject({ covered: 1, total: 2 });
		expect(s.risk.cves?.open).toBe(1);
		expect(s.openAlerts).toEqual({ critical: 1, warning: 0, info: 0, acknowledged: 0 });
		expect(p.connectorInstance.findMany.mock.calls[0][0].where).toMatchObject({ organisationId: "org_a", projectId: "proj_a" });
		expect(readExposures).toHaveBeenCalledWith("db_a", NOW);
	});

	it("counts telemetry health and skips the fleet outside the role", async () => {
		const h = await readTelemetryHealth(ENV, FULL_ACCESS, NOW);
		expect(h.kinds.sdk).toEqual({ healthy: 1, attention: 0, disconnected: 1 });
		expect(h.kinds.edge).toEqual({ healthy: 1, attention: 0, disconnected: 0 });
		expect(h.kinds.host).toEqual({ healthy: 1, attention: 0, disconnected: 1 });
		expect(h.kinds.collectors).toEqual({ healthy: 1, attention: 0, disconnected: 0 });
		expect(h.kinds.connectors).toEqual({ healthy: 1, attention: 0, disconnected: 0 });
		clearCommandCenterCache();
		p.collectorDevice.findMany.mockClear();
		const limited = await readTelemetryHealth(ENV, { alerts: false, fleet: false, connectors: false, findings: false }, NOW);
		expect(limited.kinds.edge).toBeNull();
		expect(limited.kinds.connectors).toBeNull();
		expect(limited.restricted).toEqual(["fleet", "connectors"]);
		expect(p.collectorDevice.findMany).not.toHaveBeenCalled();
	});
});
