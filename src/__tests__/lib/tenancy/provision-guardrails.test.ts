// SHIELD: a newly provisioned tenant's login is born under its limits.
// Stored passwords are sealed with the app key once database config passwords
// are encrypted at rest, so provisioning needs one here too.
process.env.NEXTAUTH_SECRET = process.env.NEXTAUTH_SECRET || "test-secret-for-provision-guardrails";
jest.mock("server-only", () => ({}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/clickhouse/migrations", () => ({ __esModule: true, default: jest.fn(async () => undefined) }));
jest.mock("@/lib/platform/otlp/tables", () => ({ missingOtelTables: jest.fn(async () => []) }));

const mockStatements: string[] = [];
const mockHosts: string[] = [];
jest.mock("@/lib/tenancy/clickhouse-admin", () => ({
	...jest.requireActual("@/lib/tenancy/clickhouse-admin"),
	withClickHouseAdmin: async (c: { host: string }, work: (run: (s: string) => Promise<void>) => Promise<unknown>) =>
		work(async (statement: string) => {
			mockStatements.push(statement);
			mockHosts.push(c.host);
		}),
}));
const mockEnsureRead = jest.fn(async () => ({ readUsername: "t_proj1_ro", created: true }));
jest.mock("@/lib/tenancy/read-credentials", () => ({
	...jest.requireActual("@/lib/tenancy/read-credentials"),
	ensureTenantReadLogin: (...a: unknown[]) => (mockEnsureRead as jest.Mock)(...a),
}));
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		databaseConfig: {
			findFirst: jest.fn(async () => null),
			create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: "cfg1", ...data })),
			findUnique: jest.fn(async () => ({ id: "cfg1" })),
		},
		projectEnvironment: { upsert: jest.fn(async () => ({})) },
		telemetrySourceBinding: {
			upsert: jest.fn(async () => ({})),
			findMany: jest.fn(async () => ["traces", "logs", "metrics", "intelligence"].map((signal) => ({ signal }))),
		},
		databaseConfigUser: { create: jest.fn(async () => ({})), findFirst: jest.fn(async () => ({ id: "owner" })) },
	},
}));

const ORIGINAL_ENV = { ...process.env };

beforeAll(() => {
	process.env.SHIELD360_EDITION = "cloud";
	process.env.INIT_DB_PASSWORD = "admin-pw";
});
afterAll(() => {
	process.env = ORIGINAL_ENV;
});

it("creates the profiles first, the login under its profile, then its read login and quota", async () => {
	const { provisionTenantDatabase } = await import("@/lib/tenancy/provision");

	const result = await provisionTenantDatabase({ projectId: "proj1", userId: "u1", tier: "paid" });

	expect(result).toMatchObject({ provisioned: true, databaseConfigId: "cfg1" });
	const createUser = mockStatements.findIndex((s) => s.startsWith("CREATE USER OR REPLACE t_proj1 "));
	const firstProfile = mockStatements.findIndex((s) => s.startsWith("CREATE SETTINGS PROFILE IF NOT EXISTS shield360_tenant "));
	expect(firstProfile).toBeGreaterThan(-1);
	expect(firstProfile).toBeLessThan(createUser);
	expect(mockStatements[createUser]).toMatch(/ SETTINGS PROFILE 'shield360_tenant'$/);
	expect(mockEnsureRead).toHaveBeenCalledWith(expect.any(Function), {
		databaseConfigId: "cfg1",
		database: "shield360_t_proj1",
		username: "t_proj1",
	});
	expect(mockStatements).toContain("ALTER USER t_proj1_ro SETTINGS PROFILE 'shield360_tenant_read'");
	expect(mockStatements.some((s) => s.startsWith("ALTER QUOTA t_proj1_quota ") && s.endsWith("TO t_proj1, t_proj1_ro"))).toBe(true);
});

it("still provisions when the read login cannot be made yet; the migrate step finishes it", async () => {
	mockEnsureRead.mockRejectedValueOnce(new Error("clickhouse busy"));
	const { provisionTenantDatabase } = await import("@/lib/tenancy/provision");
	await expect(provisionTenantDatabase({ projectId: "proj2", userId: "u1", tier: "paid" })).resolves.toMatchObject({ provisioned: true });
});

it("applies the profiles, read login and quota on the free server for a free tenant", async () => {
	process.env.FREE_DB_HOST = "clickhouse-free";
	process.env.FREE_DB_PASSWORD = "free-pw";
	mockStatements.length = 0;
	mockHosts.length = 0;
	try {
		const { provisionTenantDatabase } = await import("@/lib/tenancy/provision");
		await expect(provisionTenantDatabase({ projectId: "proj3", userId: "u1", tier: "free" })).resolves.toMatchObject({ provisioned: true });
		expect(mockHosts.length).toBeGreaterThan(0);
		expect(mockHosts.every((host) => host === "clickhouse-free")).toBe(true);
		expect(mockStatements.some((s) => s.startsWith("CREATE SETTINGS PROFILE IF NOT EXISTS shield360_tenant "))).toBe(true);
		expect(mockStatements.some((s) => s.startsWith("ALTER QUOTA t_proj3_quota "))).toBe(true);
	} finally {
		delete process.env.FREE_DB_HOST;
		delete process.env.FREE_DB_PASSWORD;
	}
});
