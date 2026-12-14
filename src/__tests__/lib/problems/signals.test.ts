/** @jest-environment node */
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		alertEvent: { findMany: jest.fn(), groupBy: jest.fn() },
		behaviorFinding: { findMany: jest.fn(), groupBy: jest.fn() },
		analystFinding: { findMany: jest.fn() },
		uptimeMonitor: { findMany: jest.fn(), groupBy: jest.fn() },
		problem: { groupBy: jest.fn() },
		databaseConfig: { findMany: jest.fn() },
	},
}));

import prisma from "@/lib/prisma";
import { readStoredSignals, registerProblemSignalSource, tenantsWithSignals } from "@/lib/problems/signals";
import { PROBLEM_LIMITS } from "@/lib/problems/shared";

// SHIELD: problems — the Postgres signal sources: scoped to the tenant, bounded, and extensible (SLO burns).

const db = prisma as unknown as Record<string, Record<string, jest.Mock>>;
const NOW = new Date("2026-11-09T12:00:00Z");
const T = { organisationId: "org", projectId: "proj", databaseConfigId: "cfg" };

beforeEach(() => {
	jest.clearAllMocks();
	db.alertEvent.findMany.mockResolvedValue([
		{ id: "a1", kind: "span", severity: "critical", title: "5xx", attributes: { service: "api" }, firedAt: new Date(NOW.getTime() - 60_000), lastSeenAt: NOW, link: "https://evil.example" },
		{ id: "a2", kind: "x", severity: "warning", title: "no service", attributes: {}, firedAt: NOW, lastSeenAt: NOW, link: null },
	]);
	db.behaviorFinding.findMany.mockResolvedValue([
		{ id: "b1", kind: "spike", category: "observability", signal: "latency", entity: "api", severity: "warning", value: 3, firstSeenAt: NOW, lastSeenAt: NOW },
		{ id: "b2", kind: "prediction", category: "observability", signal: "errors", entity: "api", severity: "warning", value: 1, firstSeenAt: NOW, lastSeenAt: NOW },
		{ id: "b3", kind: "spike", category: "security", signal: "attacks", entity: "web", severity: "critical", value: 9, firstSeenAt: NOW, lastSeenAt: NOW },
	]);
	db.analystFinding.findMany.mockResolvedValue([{ id: "f1", title: "finding", severity: "warning", alertEventId: "a1", createdAt: NOW, updatedAt: NOW }]);
	db.uptimeMonitor.findMany.mockResolvedValue([{ id: "m1", name: "home", service: "web", severity: "critical", downSince: NOW, lastCheckedAt: NOW }]);
});

it("reads each source in the tenant's scope, bounded, and places signals on services", async () => {
	const signals = await readStoredSignals(T, NOW);
	const alertWhere = db.alertEvent.findMany.mock.calls[0][0];
	expect(alertWhere.where.organisationId).toBe("org");
	expect(alertWhere.where.OR).toEqual([{ databaseConfigId: "cfg" }]);
	expect(alertWhere.take).toBe(PROBLEM_LIMITS.maxSignalsPerSource);
	expect(db.behaviorFinding.findMany.mock.calls[0][0].where.databaseConfigId).toBe("cfg");
	expect(db.analystFinding.findMany.mock.calls[0][0].where).toMatchObject({ organisationId: "org", databaseConfigId: "cfg" });
	// Not the primary environment: uptime is not read here.
	expect(db.uptimeMonitor.findMany).not.toHaveBeenCalled();
	expect(signals.map((s) => `${s.type}:${s.node}`)).toEqual(["alert:service:api", "anomaly:service:api", "detection:service:web", "detection:service:api"]);
	// A link off the console is never kept.
	expect(signals[0].link).toBe("/alerts");
});

it("reads uptime and project-wide alerts only in the primary environment, and adds registered sources", async () => {
	const slo = { type: "slo_burn" as const, read: jest.fn(async () => [{ type: "slo_burn" as const, sourceId: "slo1", node: "service:api", severity: "critical" as const, title: "p99", startedAt: 1, lastAt: 2 }]) };
	registerProblemSignalSource(slo);
	registerProblemSignalSource(slo);
	const signals = await readStoredSignals({ ...T, primary: true }, NOW);
	expect(db.alertEvent.findMany.mock.calls[0][0].where.OR).toEqual([{ databaseConfigId: "cfg" }, { projectId: "proj", databaseConfigId: null }]);
	expect(db.uptimeMonitor.findMany.mock.calls[0][0].where).toMatchObject({ organisationId: "org", projectId: "proj", status: "down" });
	expect(signals.filter((s) => s.type === "uptime")).toHaveLength(1);
	expect(signals.filter((s) => s.type === "slo_burn")).toHaveLength(1);
	expect(slo.read).toHaveBeenCalledTimes(1);
});

it("finds tenants with GROUP BY, bounded, and marks each project's oldest environment primary", async () => {
	db.alertEvent.groupBy.mockResolvedValue([{ databaseConfigId: "c2", projectId: "p1" }]);
	db.behaviorFinding.groupBy.mockResolvedValue([]);
	db.uptimeMonitor.groupBy.mockResolvedValue([{ projectId: "p1" }]);
	db.problem.groupBy.mockResolvedValue([]);
	db.databaseConfig.findMany.mockResolvedValue([
		{ id: "c1", projectId: "p1", createdAt: new Date(1), project: { organisationId: "o" } },
		{ id: "c2", projectId: "p1", createdAt: new Date(2), project: { organisationId: "o" } },
		{ id: "c3", projectId: "p1", createdAt: new Date(3), project: { organisationId: "o" } },
	]);
	const tenants = await tenantsWithSignals(NOW, 5);
	expect(tenants).toEqual([
		{ organisationId: "o", projectId: "p1", databaseConfigId: "c1", primary: true },
		{ organisationId: "o", projectId: "p1", databaseConfigId: "c2", primary: false },
	]);
	for (const m of [db.alertEvent.groupBy, db.behaviorFinding.groupBy, db.uptimeMonitor.groupBy, db.problem.groupBy]) expect(m.mock.calls[0][0].take).toBe(20);
});
