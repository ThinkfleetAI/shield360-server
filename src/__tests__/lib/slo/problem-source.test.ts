/** @jest-environment node */
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { serviceLevelObjective: { findMany: jest.fn() } } }));

import prisma from "@/lib/prisma";
import { readSloBurnSignals, sloBurnSource } from "@/lib/slo/problem-source";
import { registeredSignalSources } from "@/lib/problems/signals";
import { PROBLEM_LIMITS } from "@/lib/problems/shared";
import type { TierReading } from "@/lib/slo/shared";

// SHIELD: service level objectives as problem signals — only SLOs of the
// tenant's environment, refreshed in the lookback, whose page tier fires,
// each on its app's node; read from the stored snapshot, bounded.

const findMany = (prisma as unknown as { serviceLevelObjective: { findMany: jest.Mock } }).serviceLevelObjective.findMany;
const NOW = new Date("2026-11-09T12:00:00Z");
const SINCE = new Date(NOW.getTime() - 3_600_000);
const T = { organisationId: "org", projectId: "proj", databaseConfigId: "cfg" };
const tier = (id: TierReading["id"], alert: TierReading["alert"], firing: boolean, longBurn: number, shortMinutes: number): TierReading => ({ id, alert, factor: 1, longMinutes: 60, shortMinutes, longBurn, shortBurn: longBurn, firing });

it("registers itself as the slo_burn source", () => {
	expect(registeredSignalSources()).toContain(sloBurnSource);
	expect(sloBurnSource.type).toBe("slo_burn");
});

it("reports fast-burning SLOs of the tenant's environment on their app's node", async () => {
	findMany.mockResolvedValue([
		{ id: "slo_fast", name: "Checkout availability", service: "checkout", refreshedAt: NOW, snapshot: { tiers: [tier("page_fast", "page", true, 20, 5), tier("page_slow", "page", true, 8, 30), tier("ticket", "ticket", true, 2, 360)] } },
		{ id: "slo_ticket", name: "Slow burn only", service: "pay", refreshedAt: NOW, snapshot: { tiers: [tier("page_fast", "page", false, 2, 5), tier("ticket", "ticket", true, 2, 360)] } },
		{ id: "slo_none", name: "No snapshot", service: "web", refreshedAt: NOW, snapshot: null },
	]);
	const signals = await readSloBurnSignals(T, SINCE);
	const query = findMany.mock.calls[0][0];
	expect(query.where).toEqual({ organisationId: "org", projectId: "proj", databaseConfigId: "cfg", refreshedAt: { gte: SINCE } });
	expect(query.take).toBe(PROBLEM_LIMITS.maxSignalsPerSource);
	expect(signals).toEqual([
		{
			type: "slo_burn",
			sourceId: "slo_fast",
			node: "service:checkout",
			severity: "critical",
			title: "Checkout availability",
			startedAt: NOW.getTime() - 5 * 60_000,
			lastAt: NOW.getTime(),
			value: 20,
			link: "/telemetry/slos/slo_fast",
		},
	]);
});
