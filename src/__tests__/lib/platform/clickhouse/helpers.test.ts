/**
 * @jest-environment node
 */

jest.mock("@/clickhouse/migrations", () => ({ __esModule: true, default: jest.fn() }));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn() }));
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: { databaseConfig: { findMany: jest.fn() } },
}));
jest.mock("@/lib/scheduler/lease", () => ({ withLease: jest.fn() }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/tenancy/clickhouse-reconcile", () => ({ reconcileTenantClickHouseLimits: jest.fn() }));

import migrations from "@/clickhouse/migrations";
import { dataCollector } from "@/lib/platform/common";
import prisma from "@/lib/prisma";
import { withLease } from "@/lib/scheduler/lease";
import { migrateAllTenants, pingClickhouse } from "@/lib/platform/clickhouse/helpers";
import { reconcileTenantClickHouseLimits } from "@/lib/tenancy/clickhouse-reconcile";

const migrate = migrations as jest.Mock;
const findMany = prisma.databaseConfig.findMany as jest.Mock;
const lease = withLease as jest.Mock;
const reconcile = reconcileTenantClickHouseLimits as jest.Mock;
const NOT_CLOUD = { ran: false, tenants: 0, readLoginsCreated: 0, failed: [] };

beforeEach(() => {
	jest.clearAllMocks();
	// By default this pod gets the lease and runs the task.
	lease.mockImplementation(async (_name, _ttl, task) => ({ ran: true, result: await task() }));
	reconcile.mockResolvedValue(NOT_CLOUD);
});

describe("pinging ClickHouse", () => {
	// Every page load pings. When the ping also migrated, every page in every
	// tab on every pod walked all 41 migrations.
	it("only pings — it never runs migrations", async () => {
		(dataCollector as jest.Mock).mockResolvedValue({ data: true });
		await expect(pingClickhouse()).resolves.toEqual({ err: null, data: true });
		expect(migrate).not.toHaveBeenCalled();
		expect(lease).not.toHaveBeenCalled();
	});

	it("passes a failed ping through", async () => {
		(dataCollector as jest.Mock).mockResolvedValue({ err: "down", data: null });
		await expect(pingClickhouse()).resolves.toEqual({ err: "down", data: null });
	});
});

describe("migrating every tenant", () => {
	// The bug this replaces: startup migrated only the first database config, so
	// a schema change reached the first customer and never any other.
	it("migrates every tenant, not just the first", async () => {
		findMany.mockResolvedValue([{ id: "t1" }, { id: "t2" }, { id: "t3" }]);
		migrate.mockResolvedValue(undefined);

		const summary = await migrateAllTenants();

		expect(migrate.mock.calls.map(([id]) => id)).toEqual(["t1", "t2", "t3"]);
		expect(summary).toEqual({ ran: true, migrated: 3, failed: [], guardrails: NOT_CLOUD });
	});

	// SHIELD: tenant logins are put under their ClickHouse limits before
	// anything runs as them, and a failure there never holds back migrations.
	it("applies tenant limits before migrating, under the same lease", async () => {
		const order: string[] = [];
		reconcile.mockImplementation(async () => {
			order.push("limits");
			return { ran: true, tenants: 2, readLoginsCreated: 1, failed: [] };
		});
		findMany.mockResolvedValue([{ id: "t1" }]);
		migrate.mockImplementation(async () => {
			order.push("migrate");
		});

		const summary = await migrateAllTenants();

		expect(order).toEqual(["limits", "migrate"]);
		expect(summary.guardrails).toEqual({ ran: true, tenants: 2, readLoginsCreated: 1, failed: [] });
	});

	it("migrates even when applying tenant limits throws", async () => {
		reconcile.mockRejectedValue(new Error("clickhouse down"));
		findMany.mockResolvedValue([{ id: "t1" }]);
		migrate.mockResolvedValue(undefined);

		const summary = await migrateAllTenants();

		expect(summary.migrated).toBe(1);
		expect(summary.guardrails?.failed).toEqual([{ databaseConfigId: "*", error: "clickhouse down" }]);
	});

	it("does not touch tenant limits when another pod holds the lease", async () => {
		lease.mockResolvedValue({ ran: false, heldBy: "pod-1" });
		await migrateAllTenants();
		expect(reconcile).not.toHaveBeenCalled();
	});

	// A customer whose own ClickHouse is unreachable must not hold back
	// everyone else's upgrade.
	it("carries on past a tenant that fails", async () => {
		findMany.mockResolvedValue([{ id: "t1" }, { id: "t2" }, { id: "t3" }]);
		migrate
			.mockResolvedValueOnce(undefined)
			.mockRejectedValueOnce(new Error("connection refused"))
			.mockResolvedValueOnce(undefined);

		const summary = await migrateAllTenants();

		expect(migrate).toHaveBeenCalledTimes(3);
		expect(summary.migrated).toBe(2);
		expect(summary.failed).toEqual([
			{ databaseConfigId: "t2", error: "connection refused" },
		]);
	});

	it("does the work under a lease, so one pod does it", async () => {
		findMany.mockResolvedValue([]);
		await migrateAllTenants();
		expect(lease).toHaveBeenCalledWith("clickhouse-migrations", expect.any(Number), expect.any(Function));
	});

	it("stands aside when another pod is already migrating", async () => {
		lease.mockResolvedValue({ ran: false, heldBy: "pod-7:42:abcd1234" });

		const summary = await migrateAllTenants();

		expect(summary).toEqual({ ran: false, migrated: 0, failed: [], heldBy: "pod-7:42:abcd1234" });
		expect(findMany).not.toHaveBeenCalled();
		expect(migrate).not.toHaveBeenCalled();
	});
});
