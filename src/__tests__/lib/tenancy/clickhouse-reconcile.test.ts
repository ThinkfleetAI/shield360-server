const mockFindMany = jest.fn();
const mockCredentialFind = jest.fn();
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		databaseConfig: { findMany: (...a: unknown[]) => mockFindMany(...a) },
		databaseConfigReadCredential: { findUnique: (...a: unknown[]) => mockCredentialFind(...a) },
	},
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

const mockStatements: string[] = [];
const mockServerOf: string[] = [];
let mockFail: (statement: string) => boolean = () => false;
jest.mock("@/lib/tenancy/clickhouse-admin", () => {
	const actual = jest.requireActual("@/lib/tenancy/clickhouse-admin");
	return {
		...actual,
		withClickHouseAdmin: async (connection: { host: string }, work: (run: (s: string) => Promise<void>) => Promise<unknown>) =>
			work(async (statement: string) => {
				if (mockFail(statement)) throw new Error(`refused: ${statement.slice(0, 30)}`);
				mockStatements.push(statement);
				mockServerOf.push(connection.host);
			}),
	};
});
const mockEnsureRead = jest.fn();
jest.mock("@/lib/tenancy/read-credentials", () => ({
	...jest.requireActual("@/lib/tenancy/read-credentials"),
	ensureTenantReadLogin: (...a: unknown[]) => mockEnsureRead(...a),
}));

const mockEnsureBackground = jest.fn();
jest.mock("@/lib/tenancy/background-credentials", () => ({
	...jest.requireActual("@/lib/tenancy/background-credentials"),
	ensureTenantBackgroundLogin: (...a: unknown[]) => mockEnsureBackground(...a),
}));

import { reconcileTenantClickHouseLimits } from "@/lib/tenancy/clickhouse-reconcile";

const ORIGINAL_ENV = { ...process.env };
const tenant = (projectId: string, overrides: Record<string, unknown> = {}) => ({
	id: `cfg_${projectId}`,
	projectId,
	host: "clickhouse",
	port: "8123",
	database: `shield360_t_${projectId}`,
	username: `t_${projectId}`,
	...overrides,
});

beforeEach(() => {
	jest.clearAllMocks();
	mockStatements.length = 0;
	mockServerOf.length = 0;
	mockFail = () => false;
	process.env = { ...ORIGINAL_ENV, SHIELD360_EDITION: "cloud", INIT_DB_HOST: "clickhouse", INIT_DB_PORT: "8123", INIT_DB_PASSWORD: "pw" };
	delete process.env.SHIELD360_CLICKHOUSE_READ_USERS;
	// SHIELD: these pin the read login and quota; the background login has its own test below.
	process.env.SHIELD360_CLICKHOUSE_BACKGROUND_USERS = "off";
	mockEnsureRead.mockImplementation(async (_run, { username }: { username: string }) => ({ readUsername: `${username}_ro`, created: true }));
});

afterAll(() => {
	process.env = ORIGINAL_ENV;
});

describe("reconcileTenantClickHouseLimits", () => {
	it("does nothing outside the cloud edition, or without an administrator", async () => {
		process.env.SHIELD360_EDITION = "enterprise";
		expect((await reconcileTenantClickHouseLimits()).ran).toBe(false);
		process.env.SHIELD360_EDITION = "cloud";
		delete process.env.INIT_DB_PASSWORD;
		expect((await reconcileTenantClickHouseLimits()).ran).toBe(false);
		expect(mockFindMany).not.toHaveBeenCalled();
	});

	it("alters only logins the platform provisioned, on a server it administers", async () => {
		mockFindMany.mockResolvedValue([
			tenant("aaa"),
			// The platform's own config: its administrator, never a tenant.
			{ id: "platform", projectId: "plat", host: "clickhouse", port: "8123", database: "shield360", username: "shield360" },
			// A customer's own ClickHouse that happens to use tenant-like names.
			tenant("bbb", { host: "customer.example.com" }),
			// A tenant database whose login somebody changed.
			tenant("ccc", { username: "custom_login" }),
			{ ...tenant("ddd"), projectId: null },
		]);

		const summary = await reconcileTenantClickHouseLimits();

		expect(summary).toEqual({ ran: true, tenants: 1, readLoginsCreated: 1, failed: [] });
		const altered = mockStatements.filter((s) => s.startsWith("ALTER USER"));
		expect(altered).toEqual([
			"ALTER USER t_aaa SETTINGS PROFILE 'shield360_tenant'",
			"ALTER USER t_aaa_ro SETTINGS PROFILE 'shield360_tenant_read'",
		]);
		expect(mockStatements.join("\n")).not.toMatch(/shield360 SETTINGS|custom_login|t_bbb/);
	});

	it("sets the profiles once per server, before any tenant", async () => {
		mockFindMany.mockResolvedValue([tenant("aaa"), tenant("bbb")]);
		await reconcileTenantClickHouseLimits();
		const profileStatements = mockStatements.filter((s) => s.includes("SETTINGS PROFILE IF NOT EXISTS") || s.startsWith("ALTER SETTINGS PROFILE"));
		expect(profileStatements).toHaveLength(4);
		expect(mockStatements.slice(0, 4)).toEqual(profileStatements);
	});

	it("marks every tenant on a server failed when its profiles cannot be set", async () => {
		mockFindMany.mockResolvedValue([tenant("aaa"), tenant("bbb")]);
		mockFail = (s) => s.startsWith("CREATE SETTINGS PROFILE");
		const summary = await reconcileTenantClickHouseLimits();
		expect(summary.failed.map((f) => f.databaseConfigId)).toEqual(["cfg_aaa", "cfg_bbb"]);
		expect(mockStatements.some((s) => s.startsWith("ALTER USER"))).toBe(false);
	});

	it("carries on past a tenant that fails", async () => {
		mockFindMany.mockResolvedValue([tenant("aaa"), tenant("bbb")]);
		mockFail = (s) => s.startsWith("ALTER USER t_aaa ");
		const summary = await reconcileTenantClickHouseLimits();
		expect(summary.tenants).toBe(1);
		expect(summary.failed).toEqual([{ databaseConfigId: "cfg_aaa", error: expect.stringContaining("refused") }]);
		expect(mockStatements).toContain("ALTER USER t_bbb SETTINGS PROFILE 'shield360_tenant'");
	});

	it("makes no read logins when they are off, but keeps an existing one under its limits", async () => {
		process.env.SHIELD360_CLICKHOUSE_READ_USERS = "off";
		mockFindMany.mockResolvedValue([tenant("aaa"), tenant("bbb")]);
		mockCredentialFind.mockImplementation(async ({ where }: { where: { databaseConfigId: string } }) =>
			where.databaseConfigId === "cfg_bbb" ? { databaseConfigId: "cfg_bbb" } : null
		);

		await reconcileTenantClickHouseLimits();

		expect(mockEnsureRead).not.toHaveBeenCalled();
		expect(mockStatements).toContain("ALTER USER t_bbb_ro SETTINGS PROFILE 'shield360_tenant_read'");
		expect(mockStatements.some((s) => s.startsWith("ALTER USER t_aaa_ro"))).toBe(false);
	});

	it("covers every administered server: the free one's tenants on the free server, profiles even with no tenants", async () => {
		process.env.FREE_DB_HOST = "clickhouse-free";
		process.env.FREE_DB_PASSWORD = "free-pw";
		mockFindMany.mockResolvedValue([tenant("aaa"), tenant("fff", { host: "clickhouse-free" })]);

		const summary = await reconcileTenantClickHouseLimits();

		expect(summary).toMatchObject({ ran: true, tenants: 2, failed: [] });
		const on = (host: string) => mockStatements.filter((_, i) => mockServerOf[i] === host);
		expect(on("clickhouse")).toContain("ALTER USER t_aaa SETTINGS PROFILE 'shield360_tenant'");
		expect(on("clickhouse-free")).toContain("ALTER USER t_fff SETTINGS PROFILE 'shield360_tenant'");
		expect(on("clickhouse-free").some((s) => s.startsWith("ALTER USER t_aaa"))).toBe(false);

		// No tenants on the free server yet: its profiles are still kept current.
		mockStatements.length = 0;
		mockServerOf.length = 0;
		mockFindMany.mockResolvedValue([tenant("aaa")]);
		await reconcileTenantClickHouseLimits();
		expect(on("clickhouse-free").filter((s) => s.startsWith("ALTER SETTINGS PROFILE"))).toHaveLength(2);
	});
});

// SHIELD: the background login (span rollup backfill, background queries).
describe("reconcileTenantClickHouseLimits with background logins", () => {
	it("sets the background profile once per server and gives each provisioned tenant its background login", async () => {
		delete process.env.SHIELD360_CLICKHOUSE_BACKGROUND_USERS;
		mockFindMany.mockResolvedValue([tenant("abc"), tenant("cust", { host: "customer.example.com" })]);
		const summary = await reconcileTenantClickHouseLimits();
		expect(summary.failed).toEqual([]);
		const profileIndex = mockStatements.findIndex((s) => s.startsWith("CREATE SETTINGS PROFILE IF NOT EXISTS shield360_tenant_background"));
		expect(profileIndex).toBeGreaterThan(-1);
		expect(mockEnsureBackground).toHaveBeenCalledTimes(1);
		expect(mockEnsureBackground.mock.calls[0][1]).toEqual({ databaseConfigId: "cfg_abc", database: "shield360_t_abc", username: "t_abc" });
	});
});
