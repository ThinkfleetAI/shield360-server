/**
 * @jest-environment node
 *
 * SHIELD: hosted fair use — the hourly telemetry count: only databases on
 * Shield360's own ClickHouse, each once; a failed count keeps the last good
 * figure; one alert a month at 90%, 100% and the hard ceiling.
 */
const mockPrisma = {
	databaseConfig: { findMany: jest.fn() },
	hostedUsage: { upsert: jest.fn(), updateMany: jest.fn() },
};
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockPrisma;
	},
}));
const mockUsesBase316 = jest.fn(() => true);
jest.mock("@/lib/base316/config", () => ({ usesBase316: () => mockUsesBase316() }));
const mockSnapshot = jest.fn();
jest.mock("@/lib/base316/plan-record", () => {
	const actual = jest.requireActual("@/lib/base316/plan-record");
	return { ...actual, planSnapshot: (...a: unknown[]) => mockSnapshot(...a) };
});
jest.mock("@/lib/demo/config", () => ({ isDemoOrganisationId: () => false }));
jest.mock("@/lib/alerts/emit", () => ({ emitAlertEvent: jest.fn() }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
const mockWithLease = jest.fn(async (_name: string, _ttl: number, task: () => Promise<unknown>) => ({ ran: true, result: await task() }));
jest.mock("@/lib/scheduler/lease", () => ({ withLease: (...a: [string, number, () => Promise<unknown>]) => mockWithLease(...a) }));

import { snapshotOf } from "@/lib/base316/plan-record";
import { PLANS } from "@/lib/base316/plans";
import { meterTargets, meterTelemetry, runFairUseMeter, type MeterDeps } from "@/lib/base316/fair-use-meter";

const NOW = new Date("2026-10-19T12:23:00Z");
// SHIELD: four-pillar billing — only Free is warned (a paid plan is billed, never refused).
const ALLOWED = PLANS.personal.limits.telemetrySpansPerMonth!;

const config = (id: string, organisationId: string, over: Record<string, unknown> = {}) => ({
	id,
	host: "clickhouse",
	port: "8123",
	database: `shield360_t_${id}`,
	tracesTable: null,
	project: { organisationId },
	...over,
});

const row = (over: Record<string, unknown> = {}) => ({ id: "u1", telemetryWarnedAt: null, telemetryReachedAt: null, telemetryCeilingAt: null, ...over });

let counts: Record<string, number>;
let deps: MeterDeps;
const emit = jest.fn();

beforeEach(() => {
	jest.clearAllMocks();
	mockUsesBase316.mockReturnValue(true);
	counts = {};
	deps = {
		countSpans: jest.fn(async (target) => {
			const value = counts[target.databaseConfigId];
			if (value === undefined) throw new Error("table missing");
			return value;
		}),
		emit: emit as any,
		platformServer: (host) => host === "clickhouse",
	};
	mockSnapshot.mockResolvedValue(
		snapshotOf({ organisationId: "org-a", plan: "personal", status: "active", seats: null, limitOverrides: null, base316PlanKey: null, addOns: null } as any)
	);
	mockPrisma.hostedUsage.upsert.mockImplementation(async () => row());
	mockPrisma.hostedUsage.updateMany.mockResolvedValue({ count: 1 });
});

describe("what is counted", () => {
	it("only databases on Shield360's servers, each database once, with valid table names", async () => {
		mockPrisma.databaseConfig.findMany.mockResolvedValue([
			config("a1", "org-a"),
			config("a2", "org-a", { database: "shield360_t_a1" }), // a second config on the same database
			config("a3", "org-a", { tracesTable: "custom_traces" }),
			config("own", "org-a", { host: "customer.example" }), // the customer's own ClickHouse
			config("bad", "org-b", { tracesTable: "otel_traces; DROP TABLE x" }),
			config("b1", "org-b"),
		]);
		const targets = await meterTargets(deps);
		expect(targets.get("org-a")).toEqual([
			{ databaseConfigId: "a1", table: "otel_traces" },
			{ databaseConfigId: "a3", table: "custom_traces" },
		]);
		expect(targets.get("org-b")).toEqual([{ databaseConfigId: "b1", table: "otel_traces" }]);
	});

	it("sums the month's spans across an organization's databases and replaces the month's figure", async () => {
		mockPrisma.databaseConfig.findMany.mockResolvedValue([config("a1", "org-a"), config("a3", "org-a")]);
		counts = { a1: 100, a3: 50 };
		const result = await meterTelemetry(NOW, deps);
		expect(result).toMatchObject({ organisations: 1, counted: 1, failed: 0, alerts: 0 });
		const since = (deps.countSpans as jest.Mock).mock.calls[0][1] as Date;
		expect(since.toISOString()).toBe("2026-10-01T00:00:00.000Z");
		expect(mockPrisma.hostedUsage.upsert).toHaveBeenCalledWith(
			expect.objectContaining({
				where: { organisationId_period: { organisationId: "org-a", period: "2026-10" } },
				update: { telemetrySpans: BigInt(150), telemetryCountedAt: NOW },
			})
		);
	});

	it("keeps the last good figure when a count fails", async () => {
		mockPrisma.databaseConfig.findMany.mockResolvedValue([config("a1", "org-a"), config("a3", "org-a"), config("b1", "org-b")]);
		counts = { a1: 100, b1: 7 };
		const result = await meterTelemetry(NOW, deps);
		expect(result).toMatchObject({ organisations: 2, counted: 1, failed: 1 });
		expect(mockPrisma.hostedUsage.upsert).toHaveBeenCalledTimes(1);
		expect(mockPrisma.hostedUsage.upsert.mock.calls[0][0].where.organisationId_period.organisationId).toBe("org-b");
	});
});

describe("alerts", () => {
	beforeEach(() => {
		mockPrisma.databaseConfig.findMany.mockResolvedValue([config("a1", "org-a")]);
	});

	it("never warns a paid plan, however far past the allowance", async () => {
		mockSnapshot.mockResolvedValue(
			snapshotOf({ organisationId: "org-a", plan: "team", status: "active", seats: 5, limitOverrides: null, base316PlanKey: "saas_team_monthly", addOns: null } as any)
		);
		counts = { a1: PLANS.team.limits.telemetrySpansPerMonth! * 10 };
		expect((await meterTelemetry(NOW, deps)).alerts).toBe(0);
		expect(emit).not.toHaveBeenCalled();
	});

	it("says nothing below 90%", async () => {
		counts = { a1: Math.floor(ALLOWED * 0.89) };
		await meterTelemetry(NOW, deps);
		expect(emit).not.toHaveBeenCalled();
	});

	it("warns at 90%", async () => {
		counts = { a1: Math.ceil(ALLOWED * 0.9) };
		expect((await meterTelemetry(NOW, deps)).alerts).toBe(1);
		expect(emit).toHaveBeenCalledWith(expect.objectContaining({ kind: "fair_use.telemetry_threshold", severity: "warning", organisationId: "org-a", link: "/settings/billing" }));
	});

	it("says the allowance is reached at 100%, once, and marks 90% as passed", async () => {
		counts = { a1: ALLOWED };
		await meterTelemetry(NOW, deps);
		expect(emit).toHaveBeenCalledTimes(1);
		expect(emit).toHaveBeenCalledWith(expect.objectContaining({ kind: "fair_use.telemetry_reached" }));
		const claimed = mockPrisma.hostedUsage.updateMany.mock.calls.map(([call]) => Object.keys(call.data)[0]);
		expect(claimed).toEqual(["telemetryReachedAt", "telemetryWarnedAt"]);
	});

	it("raises a critical alert when ingest starts being refused above the ceiling", async () => {
		counts = { a1: Math.ceil(ALLOWED * 1.6) };
		await meterTelemetry(NOW, deps);
		expect(emit).toHaveBeenCalledTimes(1);
		expect(emit).toHaveBeenCalledWith(expect.objectContaining({ kind: "fair_use.telemetry_ceiling", severity: "critical", dedupeKey: "fair_use.telemetry_ceiling:2026-10" }));
	});

	it("raises each once a month", async () => {
		counts = { a1: Math.ceil(ALLOWED * 1.6) };
		mockPrisma.hostedUsage.upsert.mockImplementation(async () => row({ telemetryWarnedAt: NOW, telemetryReachedAt: NOW, telemetryCeilingAt: NOW }));
		await meterTelemetry(NOW, deps);
		mockPrisma.hostedUsage.upsert.mockImplementation(async () => row());
		mockPrisma.hostedUsage.updateMany.mockResolvedValue({ count: 0 }); // another pod claimed them
		await meterTelemetry(NOW, deps);
		expect(emit).not.toHaveBeenCalled();
	});
});

describe("the job", () => {
	it("does nothing outside the hosted SaaS", async () => {
		mockUsesBase316.mockReturnValue(false);
		expect(await runFairUseMeter(NOW, deps)).toEqual({ ran: false, reason: "not-hosted" });
		expect(mockPrisma.databaseConfig.findMany).not.toHaveBeenCalled();
	});

	it("runs once across the fleet, under a lease", async () => {
		mockPrisma.databaseConfig.findMany.mockResolvedValue([]);
		expect(await runFairUseMeter(NOW, deps)).toMatchObject({ ran: true, organisations: 0 });
		expect(mockWithLease).toHaveBeenCalledWith("hosted-fair-use-meter", expect.any(Number), expect.any(Function));
	});
});
