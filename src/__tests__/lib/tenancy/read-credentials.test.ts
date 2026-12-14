const mockFindUnique = jest.fn();
const mockUpsert = jest.fn();
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: { databaseConfigReadCredential: { findUnique: (...a: unknown[]) => mockFindUnique(...a), upsert: (...a: unknown[]) => mockUpsert(...a) } },
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import type { DatabaseConfig } from "@prisma/client";
import { encryptValue } from "@/utils/crypto";
import {
	clearReadCredentialCache,
	ensureTenantReadLogin,
	readerConfigFor,
	forgetReadCredential,
	readUsersMode,
	tenantReadUserName,
} from "@/lib/tenancy/read-credentials";
import { isReadLogin } from "@/lib/tenancy/read-login-marker";

const ORIGINAL_ENV = { ...process.env };

beforeEach(() => {
	jest.clearAllMocks();
	clearReadCredentialCache();
	process.env = { ...ORIGINAL_ENV, NEXTAUTH_SECRET: "test-secret" };
	delete process.env.SHIELD360_VAULT_ENCRYPTION_KEY;
});

afterAll(() => {
	process.env = ORIGINAL_ENV;
});

describe("readUsersMode", () => {
	it("defaults to making read logins without reading through them", () => {
		expect(readUsersMode({})).toBe("provision");
		expect(readUsersMode({ SHIELD360_CLICKHOUSE_READ_USERS: "nonsense" })).toBe("provision");
	});
	it("accepts off and on", () => {
		expect(readUsersMode({ SHIELD360_CLICKHOUSE_READ_USERS: "off" })).toBe("off");
		expect(readUsersMode({ SHIELD360_CLICKHOUSE_READ_USERS: " ON " })).toBe("on");
	});
});

describe("ensureTenantReadLogin", () => {
	const target = { databaseConfigId: "cfg1", database: "shield360_t_abc", username: "t_abc" };

	it("makes a SELECT-only login on the tenant database alone, storing its password encrypted", async () => {
		mockFindUnique.mockResolvedValue(null);
		const run = jest.fn(async () => undefined);

		const result = await ensureTenantReadLogin(run, target);

		expect(result).toEqual({ readUsername: "t_abc_ro", created: true });
		const stored = mockUpsert.mock.calls[0][0].create.passwordEncrypted as string;
		expect(stored.startsWith("enc:v1:")).toBe(true);
		const statements = (run.mock.calls as unknown as string[][]).map(([s]) => s);
		expect(statements[0]).toMatch(/^CREATE USER IF NOT EXISTS t_abc_ro IDENTIFIED WITH sha256_password BY 'Sh-[0-9a-f]{64}' SETTINGS PROFILE 'shield360_tenant_read'$/);
		expect(statements[1]).toMatch(/^ALTER USER t_abc_ro IDENTIFIED WITH sha256_password BY 'Sh-[0-9a-f]{64}' SETTINGS PROFILE 'shield360_tenant_read'$/);
		expect(statements[2]).toBe("GRANT SELECT ON shield360_t_abc.* TO t_abc_ro WITH REPLACE OPTION");
		// Stored before ClickHouse is told, so a failure after cannot lose it.
		expect(mockUpsert.mock.invocationCallOrder[0]).toBeLessThan(run.mock.invocationCallOrder[0]);
	});

	it("reuses the stored password on later runs, so reruns change nothing", async () => {
		const password = `Sh-${"a1".repeat(32)}`;
		mockFindUnique.mockResolvedValue({ databaseConfigId: "cfg1", username: "t_abc_ro", passwordEncrypted: encryptValue(password) });
		const run = jest.fn(async () => undefined);

		const result = await ensureTenantReadLogin(run, target);

		expect(result.created).toBe(false);
		expect(mockUpsert).not.toHaveBeenCalled();
		expect((run.mock.calls as unknown as string[][])[1][0]).toContain(`BY '${password}'`);
	});

	it("replaces a plain hex password from before ClickHouse Cloud, which its policy refuses", async () => {
		mockFindUnique.mockResolvedValue({ databaseConfigId: "cfg1", username: "t_abc_ro", passwordEncrypted: encryptValue("a".repeat(64)) });
		const run = jest.fn(async () => undefined);

		const result = await ensureTenantReadLogin(run, target);

		expect(result.created).toBe(true);
		expect((run.mock.calls as unknown as string[][])[0][0]).toMatch(/BY 'Sh-[0-9a-f]{64}'/);
	});

	it("replaces a password that no longer decrypts", async () => {
		mockFindUnique.mockResolvedValue({ databaseConfigId: "cfg1", username: "t_abc_ro", passwordEncrypted: "enc:v1:bad:bad:bad" });
		const result = await ensureTenantReadLogin(jest.fn(async () => undefined), target);
		expect(result.created).toBe(true);
		expect(mockUpsert).toHaveBeenCalled();
	});

	it("never lets the password reach an error", async () => {
		mockFindUnique.mockResolvedValue({ databaseConfigId: "cfg1", username: "t_abc_ro", passwordEncrypted: encryptValue("b".repeat(64)) });
		const run = jest.fn(async (statement: string) => {
			throw new Error(`Syntax error near ${statement}`);
		});
		await expect(ensureTenantReadLogin(run, target)).rejects.toThrow(/\[redacted\]/);
		await expect(ensureTenantReadLogin(run, target)).rejects.not.toThrow("b".repeat(64));
	});

	it("refuses identifiers that are not plain", async () => {
		await expect(ensureTenantReadLogin(jest.fn(), { ...target, database: "x; DROP" })).rejects.toThrow(/identifier/);
		expect(mockFindUnique).not.toHaveBeenCalled();
	});
});

describe("readerConfigFor", () => {
	const config = {
		id: "cfg1",
		username: "t_abc",
		password: "rw-secret",
		updatedAt: new Date("2026-01-01T00:00:00Z"),
	} as unknown as DatabaseConfig;
	const stored = { databaseConfigId: "cfg1", username: "t_abc_ro", passwordEncrypted: "", updatedAt: new Date("2026-02-01T00:00:00Z") };

	it("leaves the config alone unless read logins are on", async () => {
		for (const mode of [undefined, "off", "provision"]) {
			if (mode) process.env.SHIELD360_CLICKHOUSE_READ_USERS = mode;
			else delete process.env.SHIELD360_CLICKHOUSE_READ_USERS;
			expect(await readerConfigFor(config)).toBe(config);
		}
		expect(mockFindUnique).not.toHaveBeenCalled();
	});

	it("connects as the read login when on and the config has one", async () => {
		process.env.SHIELD360_CLICKHOUSE_READ_USERS = "on";
		mockFindUnique.mockResolvedValue({ ...stored, passwordEncrypted: encryptValue("ro-secret") });

		const reader = await readerConfigFor(config);

		expect(reader).toMatchObject({ id: "cfg1", username: "t_abc_ro", password: "ro-secret" });
		expect(reader.updatedAt).toEqual(stored.updatedAt);
		expect(isReadLogin(reader)).toBe(true);
		expect(isReadLogin(config)).toBe(false);
		expect(config.username).toBe("t_abc");
	});

	it("reads with the config's own login when it has no read login", async () => {
		process.env.SHIELD360_CLICKHOUSE_READ_USERS = "on";
		mockFindUnique.mockResolvedValue(null);
		expect(await readerConfigFor(config)).toBe(config);
	});

	it("falls back to the config's own login when the read password does not decrypt or the lookup fails", async () => {
		process.env.SHIELD360_CLICKHOUSE_READ_USERS = "on";
		mockFindUnique.mockResolvedValueOnce({ ...stored, passwordEncrypted: "enc:v1:x:y:z" });
		expect(await readerConfigFor(config)).toBe(config);
		clearReadCredentialCache();
		mockFindUnique.mockRejectedValueOnce(new Error("postgres down"));
		expect(await readerConfigFor(config)).toBe(config);
	});

	it("looks a config up once a minute, not on every read", async () => {
		process.env.SHIELD360_CLICKHOUSE_READ_USERS = "on";
		mockFindUnique.mockResolvedValue({ ...stored, passwordEncrypted: encryptValue("ro-secret") });
		await readerConfigFor(config);
		await readerConfigFor(config);
		expect(mockFindUnique).toHaveBeenCalledTimes(1);
	});

	it("looks the credential up again once the config changes (moved to another server)", async () => {
		process.env.SHIELD360_CLICKHOUSE_READ_USERS = "on";
		mockFindUnique.mockResolvedValueOnce({ ...stored, passwordEncrypted: encryptValue("old-server") });
		expect((await readerConfigFor(config)).password).toBe("old-server");

		mockFindUnique.mockResolvedValueOnce({ ...stored, passwordEncrypted: encryptValue("new-server"), updatedAt: new Date() });
		const moved = { ...config, host: "clickhouse", updatedAt: new Date(Date.now() + 1000) } as DatabaseConfig;
		expect((await readerConfigFor(moved)).password).toBe("new-server");
		expect(mockFindUnique).toHaveBeenCalledTimes(2);
	});

	it("forgets a credential when its read login is replaced", async () => {
		process.env.SHIELD360_CLICKHOUSE_READ_USERS = "on";
		mockFindUnique.mockResolvedValue({ ...stored, passwordEncrypted: encryptValue("ro-secret") });
		await readerConfigFor(config);
		forgetReadCredential("cfg1");
		await readerConfigFor(config);
		expect(mockFindUnique).toHaveBeenCalledTimes(2);
	});

	it("names the read login after the tenant login", () => {
		expect(tenantReadUserName("t_abc")).toBe("t_abc_ro");
	});
});
