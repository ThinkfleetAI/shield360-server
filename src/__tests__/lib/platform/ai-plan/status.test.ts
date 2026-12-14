/**
 * @jest-environment node
 *
 * The plan-limits view: each account's latest limits and this month's extra
 * usage once across machines, stale figures marked, a passed reset not shown
 * as a reached limit, and every machine's plan-usage health.
 */
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));

import { composePlanStatus, type StatusReading } from "@/lib/platform/ai-plan/status";

const r = (hostName: string, fetchedAt: string, patch: Partial<StatusReading> = {}): StatusReading => ({
	accountHash: "a".repeat(32),
	userName: "ana",
	hostName,
	plan: "claude_max",
	tier: "default_claude_max_20x",
	fetchedAt: new Date(fetchedAt),
	anchorDay: null,
	fiveHourUtil: 20,
	fiveHourResetsAt: new Date("2026-10-23T15:00:00Z"),
	fiveHourLocked: "",
	sevenDayUtil: 100,
	sevenDayResetsAt: new Date("2026-10-27T09:00:00Z"),
	sevenDayLocked: "",
	extraStatus: "ok",
	extraEnabled: true,
	extraUsed: 295.36,
	extraCurrency: "USD",
	extraMonthlyLimit: 500,
	extraCapReached: false,
	...patch,
});

describe("composePlanStatus", () => {
	const now = new Date("2026-10-23T12:00:00Z");

	it("shows the example account: weekly limit reached, $295.36 extra usage once", () => {
		const status = composePlanStatus(
			[r("laptop", "2026-10-23T09:00:00Z"), r("desktop", "2026-10-22T18:00:00Z"), r("laptop", "2026-10-05T10:00:00Z", { extraUsed: 50, sevenDayUtil: 30 })],
			[],
			now
		);
		expect(status.accounts).toHaveLength(1);
		expect(status.accounts[0]).toMatchObject({
			userName: "ana",
			hosts: ["desktop", "laptop"],
			asOf: "2026-10-23T09:00:00.000Z",
			stale: false,
			limitReached: true,
			sevenDay: { utilization: 100, reached: true },
			fiveHour: { utilization: 20, reached: false },
			extra: { enabled: true, usedThisMonth: 295.36, monthlyLimit: 500, month: "2026-10", monthBasis: "calendar" },
		});
	});

	it("marks figures stale past the threshold, and a passed reset as no longer reached", () => {
		const status = composePlanStatus([r("laptop", "2026-10-20T09:00:00Z", { sevenDayResetsAt: new Date("2026-10-21T00:00:00Z") })], [], now);
		expect(status.accounts[0].stale).toBe(true);
		expect(status.accounts[0].sevenDay).toMatchObject({ reached: false, utilization: 0 });
		expect(status.accounts[0].limitReached).toBe(false);
	});

	it("lists each machine's health, an old collector included", () => {
		const status = composePlanStatus(
			[],
			[
				{ userName: "bo", hostName: "b-mbp", planTier: "claude_pro", planUsageStatus: "", readerVersion: 1, lastSeenAt: now },
				{ userName: "ana", hostName: "laptop", planTier: "claude_max", planUsageStatus: "unrecognised", readerVersion: 2, lastSeenAt: now },
			],
			now
		);
		expect(status.machines.map((m) => [m.userName, m.status])).toEqual([
			["ana", "unrecognised"],
			["bo", "collector_outdated"],
		]);
	});
});
