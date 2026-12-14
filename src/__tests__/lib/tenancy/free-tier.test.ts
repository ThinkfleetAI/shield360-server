/**
 * @jest-environment node
 */
jest.mock("server-only", () => ({}));

const mockCommands: { url: string; query: string }[] = [];
jest.mock("@clickhouse/client", () => ({
	createClient: ({ url }: { url: string }) => ({
		command: async ({ query }: { query: string }) => {
			mockCommands.push({ url, query });
		},
		close: async () => undefined,
	}),
}));
const mockMigrations = jest.fn();
jest.mock("@/clickhouse/migrations", () => ({ __esModule: true, default: (...a: unknown[]) => mockMigrations(...a) }));
jest.mock("@/lib/platform/otlp/tables", () => ({ missingOtelTables: async () => [] }));
jest.mock("@/lib/scheduler/lease", () => ({
	withLease: async (_n: string, _t: number, task: () => Promise<unknown>) => ({ ran: true, result: await task() }),
}));
const mockProvisionsAtCreation = jest.fn();
jest.mock("@/lib/tenancy/provision-policy", () => ({ provisionsAtCreation: (...a: unknown[]) => mockProvisionsAtCreation(...a) }));

const mockPrisma = {
	project: { findUnique: jest.fn() },
	databaseConfig: { findFirst: jest.fn(), findUnique: jest.fn(), findMany: jest.fn(), create: jest.fn(), update: jest.fn(), count: jest.fn() },
	databaseConfigUser: { create: jest.fn(), findFirst: jest.fn() },
	telemetrySourceBinding: { upsert: jest.fn(), findMany: jest.fn() },
	projectEnvironment: { upsert: jest.fn() },
	retiredTenantDatabase: { create: jest.fn(), findMany: jest.fn(), update: jest.fn() },
	clickhouseMigrations: { deleteMany: jest.fn() },
	databaseConfigReadCredential: { findUnique: jest.fn(), upsert: jest.fn(), deleteMany: jest.fn() },
};
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockPrisma;
	},
}));

import {
	adminConnectionForHost,
	administeredServers,
	provisioningAdmin,
	tierForHost,
} from "@/lib/tenancy/clickhouse-admin";
import { provisionTenantDatabase } from "@/lib/tenancy/provision";
import { openDatabaseConfigPassword } from "@/lib/tenancy/db-config-password";
import { dropRetiredDatabases, retargetDatabaseConfig } from "@/lib/tenancy/retarget";

const env = { ...process.env };
const CLOUD = {
	SHIELD360_EDITION: "cloud",
	INIT_DB_HOST: "clickhouse",
	INIT_DB_PORT: "8123",
	INIT_DB_USERNAME: "admin",
	INIT_DB_PASSWORD: "paid-admin",
	FREE_DB_HOST: "clickhouse-free",
	FREE_DB_PORT: "8123",
	FREE_DB_USERNAME: "admin",
	FREE_DB_PASSWORD: "free-admin",
	SHIELD360_VAULT_ENCRYPTION_KEY: "test-vault-key-for-free-tier-suite",
};

beforeEach(() => {
	jest.clearAllMocks();
	mockCommands.length = 0;
	process.env = { ...env, ...CLOUD };
	mockPrisma.project.findUnique.mockResolvedValue({ organisationId: "org-1" });
	mockPrisma.databaseConfig.findFirst.mockResolvedValue(null);
	mockPrisma.databaseConfig.create.mockImplementation(async ({ data }) => ({ id: "cfg-1", ...data }));
	mockPrisma.databaseConfig.findUnique.mockResolvedValue({ id: "cfg-1" });
	mockPrisma.databaseConfigUser.findFirst.mockResolvedValue({ id: "owner" });
	mockPrisma.telemetrySourceBinding.findMany.mockResolvedValue(
		["traces", "logs", "metrics", "intelligence"].map((signal) => ({ signal }))
	);
});
afterAll(() => {
	process.env = env;
});

describe("which ClickHouse server", () => {
	it("resolves the paid and the free server by host", () => {
		expect(tierForHost("clickhouse", "8123")).toBe("paid");
		expect(tierForHost("clickhouse-free", 8123)).toBe("free");
		expect(tierForHost("customer.example.com", "8123")).toBeNull();
		expect(adminConnectionForHost("clickhouse-free", "8123")?.password).toBe("free-admin");
		expect(administeredServers()).toHaveLength(2);
	});

	it("puts free tenants on the paid server when there is no free server", () => {
		delete process.env.FREE_DB_PASSWORD;
		expect(provisioningAdmin("free")).toMatchObject({ tier: "paid", admin: { host: "clickhouse" } });
		expect(tierForHost("clickhouse-free", "8123")).toBeNull();
	});

	it("administers nothing on a self-hosted deployment", () => {
		delete process.env.INIT_DB_PASSWORD;
		expect(adminConnectionForHost("clickhouse", "8123")).toBeNull();
		expect(administeredServers()).toEqual([]);
	});
});

describe("provisioning by plan", () => {
	it("provisions a Personal organization's tenant on the free server", async () => {
		mockProvisionsAtCreation.mockResolvedValue(false);
		const result = await provisionTenantDatabase({ projectId: "proj1", userId: "u1" });
		expect(result.provisioned).toBe(true);
		expect(mockCommands.every((c) => c.url === "http://clickhouse-free:8123")).toBe(true);
		expect(mockPrisma.databaseConfig.create.mock.calls[0][0].data).toMatchObject({ host: "clickhouse-free", port: "8123" });
		expect(mockPrisma.databaseConfig.create.mock.calls[0][0].data.password).toMatch(/^enc:v1:/);
		// The guardrails go to the free server too: profiles, the login under its
		// profile, the SELECT-only login and the quota.
		const queries = mockCommands.map((c) => c.query);
		expect(queries).toContain(queries.find((q) => q.startsWith("CREATE SETTINGS PROFILE IF NOT EXISTS shield360_tenant ")));
		expect(queries.find((q) => q.startsWith("CREATE USER OR REPLACE t_proj1 "))).toMatch(/SETTINGS PROFILE 'shield360_tenant'$/);
		expect(queries.some((q) => q.startsWith("CREATE USER IF NOT EXISTS t_proj1_ro "))).toBe(true);
		expect(queries).toContain("GRANT SELECT ON shield360_t_proj1.* TO t_proj1_ro WITH REPLACE OPTION");
		expect(queries.some((q) => q.startsWith("ALTER QUOTA t_proj1_quota "))).toBe(true);
		expect(mockPrisma.databaseConfigReadCredential.upsert.mock.calls[0][0].create.passwordEncrypted).toMatch(/^enc:v1:/);
	});

	it("provisions a paid organization's tenant on the paid server", async () => {
		mockProvisionsAtCreation.mockResolvedValue(true);
		await provisionTenantDatabase({ projectId: "proj1", userId: "u1" });
		expect(mockCommands.every((c) => c.url === "http://clickhouse:8123")).toBe(true);
		expect(mockPrisma.databaseConfig.create.mock.calls[0][0].data.host).toBe("clickhouse");
	});
});

describe("moving a tenant to the paid server on upgrade", () => {
	const freeConfig = {
		id: "cfg-1",
		host: "clickhouse-free",
		port: "8123",
		database: "shield360_t_proj1",
		username: "t_proj1",
		projectId: "proj1",
		environment: "production",
	};

	it("makes a fresh database on the paid server and repoints the same config", async () => {
		mockPrisma.databaseConfig.findUnique.mockResolvedValueOnce(freeConfig).mockResolvedValue({ id: "cfg-1" });
		const result = await retargetDatabaseConfig("cfg-1", "paid", 30);
		expect(result).toEqual({ databaseConfigId: "cfg-1", from: "free", to: "paid" });
		expect(mockCommands.length).toBeGreaterThan(3);
		expect(mockCommands.every((c) => c.url === "http://clickhouse:8123")).toBe(true);
		expect(mockCommands[0].query).toBe("CREATE DATABASE IF NOT EXISTS shield360_t_proj1");
		// Guardrails and a fresh SELECT-only login on the paid server; the old
		// server's read credential is removed before a new one is stored.
		const queries = mockCommands.map((c) => c.query);
		expect(queries.some((q) => q.startsWith("CREATE SETTINGS PROFILE IF NOT EXISTS shield360_tenant_read "))).toBe(true);
		expect(queries.some((q) => q.startsWith("CREATE USER IF NOT EXISTS t_proj1_ro "))).toBe(true);
		expect(queries.some((q) => q.startsWith("ALTER QUOTA t_proj1_quota "))).toBe(true);
		expect(mockPrisma.databaseConfigReadCredential.deleteMany).toHaveBeenCalledWith({ where: { databaseConfigId: "cfg-1" } });
		expect(mockPrisma.databaseConfigReadCredential.deleteMany.mock.invocationCallOrder[0]).toBeLessThan(
			mockPrisma.databaseConfigReadCredential.upsert.mock.invocationCallOrder[0]
		);
		expect(mockPrisma.retiredTenantDatabase.create.mock.calls[0][0].data).toMatchObject({
			tier: "free",
			host: "clickhouse-free",
			database: "shield360_t_proj1",
			organisationId: "org-1",
		});
		const update = mockPrisma.databaseConfig.update.mock.calls[0][0];
		expect(update.where).toEqual({ id: "cfg-1" });
		expect(update.data.host).toBe("clickhouse");
		// Stored encrypted, and it opens to the password the new login was made with.
		expect(update.data.password).toMatch(/^enc:v1:/);
		const createdLogin = queries.find((q) => q.startsWith("CREATE USER OR REPLACE t_proj1 ")) || "";
		expect(createdLogin).toContain(`BY '${openDatabaseConfigPassword(update.data.password)}'`);
		expect(openDatabaseConfigPassword(update.data.password)).toMatch(/^Sh-[a-f0-9]{64}$/);
		expect(mockPrisma.clickhouseMigrations.deleteMany).toHaveBeenCalledWith({ where: { databaseConfigId: "cfg-1" } });
		expect(mockMigrations).toHaveBeenCalledWith("cfg-1");
	});

	it("never moves a customer's own ClickHouse or one already on the paid server", async () => {
		mockPrisma.databaseConfig.findUnique.mockResolvedValueOnce({ ...freeConfig, host: "db.customer.com" });
		expect(await retargetDatabaseConfig("cfg-1", "paid", 30)).toEqual({ skipped: "not-platform-made" });
		mockPrisma.databaseConfig.findUnique.mockResolvedValueOnce({ ...freeConfig, host: "clickhouse" });
		expect(await retargetDatabaseConfig("cfg-1", "paid", 30)).toEqual({ skipped: "already-there" });
		mockPrisma.databaseConfig.findUnique.mockResolvedValueOnce({ ...freeConfig, database: "shared" });
		expect(await retargetDatabaseConfig("cfg-1", "paid", 30)).toEqual({ skipped: "not-platform-made" });
		expect(mockCommands).toEqual([]);
		expect(mockPrisma.databaseConfig.update).not.toHaveBeenCalled();
	});
});

describe("dropping retired databases", () => {
	const row = {
		id: "r1",
		organisationId: "org-1",
		projectId: "proj1",
		tier: "free",
		host: "clickhouse-free",
		port: "8123",
		database: "shield360_t_proj1",
		username: "t_proj1",
	};

	it("drops a due one on its own server and records it", async () => {
		mockPrisma.retiredTenantDatabase.findMany.mockResolvedValue([row]);
		mockPrisma.databaseConfig.count.mockResolvedValue(0);
		expect(await dropRetiredDatabases()).toEqual({ dropped: 1, errors: 0 });
		expect(mockCommands).toEqual([
			{ url: "http://clickhouse-free:8123", query: "DROP DATABASE IF EXISTS shield360_t_proj1 SYNC" },
			{ url: "http://clickhouse-free:8123", query: "DROP QUOTA IF EXISTS t_proj1_quota" },
			{ url: "http://clickhouse-free:8123", query: "DROP USER IF EXISTS t_proj1_ro" },
			{ url: "http://clickhouse-free:8123", query: "DROP QUOTA IF EXISTS t_proj1_bg_quota" },
			{ url: "http://clickhouse-free:8123", query: "DROP USER IF EXISTS t_proj1_bg" },
			{ url: "http://clickhouse-free:8123", query: "DROP USER IF EXISTS t_proj1" },
		]);
	});

	it("refuses when a config still names it, or the name or server is wrong", async () => {
		const log = jest.spyOn(console, "log").mockImplementation(() => undefined);
		mockPrisma.retiredTenantDatabase.findMany.mockResolvedValue([
			row,
			{ ...row, id: "r2", database: "default" },
			{ ...row, id: "r3", host: "db.customer.com" },
			{ ...row, id: "r4", tier: "paid" },
		]);
		mockPrisma.databaseConfig.count.mockResolvedValue(1);
		expect(await dropRetiredDatabases()).toEqual({ dropped: 0, errors: 4 });
		expect(mockCommands).toEqual([]);
		log.mockRestore();
	});
});
