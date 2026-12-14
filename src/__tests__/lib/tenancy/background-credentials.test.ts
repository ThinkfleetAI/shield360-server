// SHIELD: a tenant's background login (span rollup backfill, background
// queries): its own profile and quota, grants on its own database only, a
// password stored encrypted and never in an error.
const mockFindUnique = jest.fn();
const mockUpsert = jest.fn();
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		databaseConfigBackgroundCredential: { findUnique: (...a: unknown[]) => mockFindUnique(...a), upsert: (...a: unknown[]) => mockUpsert(...a) },
	},
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import type { DatabaseConfig } from "@prisma/client";
import { encryptValue } from "@/utils/crypto";
import {
	backgroundConfigFor,
	backgroundGrantStatement,
	backgroundUsersEnabled,
	ensureTenantBackgroundLogin,
} from "@/lib/tenancy/background-credentials";

const ORIGINAL_ENV = { ...process.env };
beforeEach(() => {
	jest.clearAllMocks();
	process.env = { ...ORIGINAL_ENV, NEXTAUTH_SECRET: "test-secret" };
	delete process.env.SHIELD360_VAULT_ENCRYPTION_KEY;
});
afterAll(() => {
	process.env = ORIGINAL_ENV;
});

it("is made unless turned off", () => {
	expect(backgroundUsersEnabled({})).toBe(true);
	expect(backgroundUsersEnabled({ SHIELD360_CLICKHOUSE_BACKGROUND_USERS: "off" })).toBe(false);
});

it("grants the tenant's own database and nothing else", () => {
	expect(backgroundGrantStatement("shield360_t_a", "t_a_bg")).toBe(
		"GRANT SELECT, INSERT, ALTER, CREATE TABLE, DROP TABLE, TRUNCATE, SHOW TABLES, SHOW COLUMNS ON shield360_t_a.* TO t_a_bg WITH REPLACE OPTION"
	);
	expect(() => backgroundGrantStatement("x; DROP", "t_a_bg")).toThrow(/identifier/);
});

it("creates the login under its profile, grants and quota, storing the password encrypted", async () => {
	mockFindUnique.mockResolvedValue(null);
	const statements: string[] = [];
	const result = await ensureTenantBackgroundLogin(async (s) => {
		statements.push(s);
	}, { databaseConfigId: "cfg", database: "shield360_t_a", username: "t_a" });
	expect(result).toEqual({ backgroundUsername: "t_a_bg", created: true });
	const stored = mockUpsert.mock.calls[0][0].create.passwordEncrypted as string;
	expect(stored.startsWith("enc:v1:")).toBe(true);
	expect(statements[0]).toMatch(/^CREATE USER IF NOT EXISTS t_a_bg IDENTIFIED WITH sha256_password BY 'Sh-[0-9a-f]{64}' SETTINGS PROFILE 'shield360_tenant_background'$/);
	expect(statements).toContain("ALTER USER t_a_bg SETTINGS PROFILE 'shield360_tenant_background'");
	expect(statements.some((s) => s.startsWith("CREATE QUOTA IF NOT EXISTS t_a_bg_quota"))).toBe(true);
	expect(statements.some((s) => s.includes("t_a_quota"))).toBe(false);
});

it("keeps the password out of a refused statement's error", async () => {
	mockFindUnique.mockResolvedValue({ username: "t_a_bg", passwordEncrypted: encryptValue("s3cr3t-password-value") });
	await expect(
		ensureTenantBackgroundLogin(async (s) => {
			throw new Error(`refused: ${s}`);
		}, { databaseConfigId: "cfg", database: "shield360_t_a", username: "t_a" })
	).rejects.toThrow(/\[redacted\]/);
});

it("connects background work as the background login, or not at all", async () => {
	const config = { id: "cfg", username: "t_a", password: "enc:v1:x", host: "h", port: "8123", database: "d" } as unknown as DatabaseConfig;
	mockFindUnique.mockResolvedValueOnce(null);
	expect(await backgroundConfigFor(config)).toBeNull();
	mockFindUnique.mockResolvedValueOnce({ username: "t_a_bg", passwordEncrypted: encryptValue("pw-bg") });
	expect(await backgroundConfigFor(config)).toMatchObject({ username: "t_a_bg", password: "pw-bg", database: "d" });
});
