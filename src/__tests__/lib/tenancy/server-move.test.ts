/**
 * @jest-environment node
 *
 * Moving the platform's ClickHouse databases off old servers onto the one
 * INIT_DB_* names (ClickHouse Cloud).
 */
jest.mock("server-only", () => ({}));

const mockCommands: { url: string; query: string }[] = [];
jest.mock("@clickhouse/client", () => ({
	createClient: ({ url }: { url: string }) => ({
		command: async ({ query }: { query: string }) => {
			mockCommands.push({ url, query });
		},
		query: async () => ({ json: async () => [{ n: "1" }] }),
		close: async () => undefined,
	}),
}));
const mockMigrations = jest.fn();
jest.mock("@/clickhouse/migrations", () => ({ __esModule: true, default: (...a: unknown[]) => mockMigrations(...a) }));
jest.mock("@/lib/platform/otlp/tables", () => ({ missingOtelTables: async () => [] }));
jest.mock("@/lib/scheduler/lease", () => ({
	withLease: async (_n: string, _t: number, task: () => Promise<unknown>) => ({ ran: true, result: await task() }),
}));
const mockCopy = jest.fn();
jest.mock("@/lib/tenancy/tenant-data-copy", () => ({ copyTenantDatabase: (...a: unknown[]) => mockCopy(...a) }));

const mockPrisma = {
	databaseConfig: { findMany: jest.fn(), findUnique: jest.fn(), update: jest.fn() },
	databaseConfigUser: { findFirst: jest.fn() },
	telemetrySourceBinding: { upsert: jest.fn(), findMany: jest.fn() },
	clickhouseMigrations: { deleteMany: jest.fn() },
};
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockPrisma;
	},
}));

import { openDatabaseConfigPassword } from "@/lib/tenancy/db-config-password";
import { copyMovedDatabases, moveConfigsToPlatformServer, moveSources } from "@/lib/tenancy/server-move";

const CLOUD_HOST = "https://abc.us-east-2.aws.clickhouse.cloud";
const ENV = {
	SHIELD360_EDITION: "cloud",
	INIT_DB_HOST: CLOUD_HOST,
	INIT_DB_PORT: "8443",
	INIT_DB_USERNAME: "default",
	INIT_DB_PASSWORD: "cloud-admin",
	SHIELD360_CLICKHOUSE_MOVE_SOURCES: JSON.stringify([
		{ host: "clickhouse", port: "8123", username: "default", password: "old-paid" },
		{ host: "clickhouse-free", port: "8123", username: "default", password: "old-free" },
	]),
};

const tenant = {
	id: "cfg-t",
	host: "clickhouse-free",
	port: "8123",
	database: "shield360_t_proj1",
	username: "t_proj1",
	projectId: "proj1",
	environment: "production",
};
const platform = { id: "cfg-p", host: "clickhouse", port: "8123", database: "shield360", username: "default", projectId: "seed", environment: "production" };
const customer = { id: "cfg-c", host: "clickhouse", port: "8123", database: "theirs", username: "someone", projectId: "proj2", environment: "production" };
const elsewhere = { id: "cfg-e", host: "their.clickhouse.example", port: "8443", database: "x", username: "y", projectId: "proj3", environment: "production" };

const saved = { ...process.env };
beforeEach(() => {
	jest.clearAllMocks();
	mockCommands.length = 0;
	process.env = { ...saved, ...ENV, SHIELD360_VAULT_ENCRYPTION_KEY: "test-key-for-db-config-passwords-0123456789" };
	mockPrisma.databaseConfig.findMany.mockResolvedValue([tenant, platform, customer, elsewhere]);
	mockPrisma.databaseConfig.findUnique.mockResolvedValue({ id: "x" });
	mockPrisma.databaseConfigUser.findFirst.mockResolvedValue({ userId: "u" });
	mockPrisma.telemetrySourceBinding.findMany.mockResolvedValue(
		["traces", "logs", "metrics", "intelligence"].map((signal) => ({ signal }))
	);
	mockCopy.mockResolvedValue([{ table: "otel_traces", rows: 3 }]);
});
afterAll(() => {
	process.env = saved;
});

describe("moveSources", () => {
	it("reads the old servers, with defaults, and nothing when unset", () => {
		expect(moveSources({})).toEqual([]);
		expect(moveSources({ SHIELD360_CLICKHOUSE_MOVE_SOURCES: '[{"host":"h","password":"p"}]' })).toEqual([
			{ host: "h", port: "8123", username: "default", password: "p" },
		]);
		expect(() => moveSources({ SHIELD360_CLICKHOUSE_MOVE_SOURCES: '[{"host":"h"}]' })).toThrow(/needs host and password/);
	});
});

describe("moveConfigsToPlatformServer", () => {
	it("repoints platform-made configs to the new server, over HTTPS, and leaves the rest", async () => {
		const { summary, pending } = await moveConfigsToPlatformServer(process.env);

		expect(summary.moved).toEqual(["cfg-t", "cfg-p"]);
		expect(summary.notMovable).toEqual(["cfg-c"]);
		expect(summary.failed).toEqual([]);
		expect(pending.map((p) => p.source.host)).toEqual(["clickhouse-free", "clickhouse"]);

		// The tenant: a database and login on Cloud, made over HTTPS.
		expect(mockCommands.every((c) => c.url === `${CLOUD_HOST}:8443`)).toBe(true);
		expect(mockCommands.map((c) => c.query)).toContain("CREATE DATABASE IF NOT EXISTS shield360_t_proj1");
		expect(mockCommands.map((c) => c.query)).toContain("CREATE DATABASE IF NOT EXISTS shield360");

		const updates = mockPrisma.databaseConfig.update.mock.calls.map(([arg]) => arg);
		const tenantUpdate = updates.find((u) => u.where.id === "cfg-t")!;
		expect(tenantUpdate.data).toMatchObject({ host: CLOUD_HOST, port: "8443" });
		expect(openDatabaseConfigPassword(tenantUpdate.data.password)).toMatch(/^Sh-[a-f0-9]{64}$/);
		// The platform's own config moves with the new server's administrator.
		const platformUpdate = updates.find((u) => u.where.id === "cfg-p")!;
		expect(platformUpdate.data).toMatchObject({ host: CLOUD_HOST, port: "8443", username: "default" });
		expect(openDatabaseConfigPassword(platformUpdate.data.password)).toBe("cloud-admin");

		// Both get their schema built on the new server.
		expect(mockPrisma.clickhouseMigrations.deleteMany).toHaveBeenCalledWith({ where: { databaseConfigId: "cfg-t" } });
		expect(mockMigrations).toHaveBeenCalledWith("cfg-t");
		expect(mockMigrations).toHaveBeenCalledWith("cfg-p");
		// Nothing is ever done to the customer's own database, or one elsewhere.
		expect(updates.some((u) => ["cfg-c", "cfg-e"].includes(u.where.id))).toBe(false);
	});

	it("limits a trial run to the configs named", async () => {
		const { summary } = await moveConfigsToPlatformServer({ ...process.env, SHIELD360_CLICKHOUSE_MOVE_ONLY: "cfg-t" });
		expect(summary.moved).toEqual(["cfg-t"]);
	});

	it("refuses to run while INIT_DB_* still names an old server", async () => {
		await expect(moveConfigsToPlatformServer({ ...process.env, INIT_DB_HOST: "clickhouse", INIT_DB_PORT: "8123" })).rejects.toThrow(
			/point INIT_DB_\* at the new server first/
		);
	});

	it("does nothing without move sources", async () => {
		const { summary } = await moveConfigsToPlatformServer({ ...process.env, SHIELD360_CLICKHOUSE_MOVE_SOURCES: "" });
		expect(summary.ran).toBe(false);
		expect(mockPrisma.databaseConfig.update).not.toHaveBeenCalled();
	});
});

describe("copyMovedDatabases", () => {
	it("copies every moved database from its old server to the new one", async () => {
		const { summary, pending } = await moveConfigsToPlatformServer(process.env);
		mockPrisma.databaseConfig.findMany.mockResolvedValue([]);
		const done = await copyMovedDatabases(summary, pending, process.env, 0);

		expect(mockCopy).toHaveBeenCalledTimes(2);
		const [source, target, database] = mockCopy.mock.calls[0];
		expect(source).toMatchObject({ host: "clickhouse-free", password: "old-free" });
		expect(target).toMatchObject({ host: CLOUD_HOST, port: "8443" });
		expect(database).toBe("shield360_t_proj1");
		expect(done.copied.map((c) => c.databaseConfigId)).toEqual(["cfg-t", "cfg-p"]);
	});

	it("finishes the copy of a config an earlier run already repointed", async () => {
		mockPrisma.databaseConfig.findMany.mockResolvedValue([{ ...tenant, host: CLOUD_HOST, port: "8443" }]);
		const done = await copyMovedDatabases({ ran: true, moved: [], copied: [], failed: [], notMovable: [] }, [], process.env, 0);
		// Found on both old servers by the mocked query; the ledger makes the second a no-op.
		expect(mockCopy).toHaveBeenCalled();
		expect(done.copied[0]).toMatchObject({ databaseConfigId: "cfg-t", database: "shield360_t_proj1" });
	});

	it("reports a failed copy instead of throwing", async () => {
		const { summary, pending } = await moveConfigsToPlatformServer(process.env);
		mockPrisma.databaseConfig.findMany.mockResolvedValue([]);
		mockCopy.mockRejectedValueOnce(new Error("network down"));
		const done = await copyMovedDatabases(summary, pending, process.env, 0);
		expect(done.failed).toEqual([{ databaseConfigId: "cfg-t", error: "copy: network down" }]);
		expect(done.copied.map((c) => c.databaseConfigId)).toEqual(["cfg-p"]);
	});
});
