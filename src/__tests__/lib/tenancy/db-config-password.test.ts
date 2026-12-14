import {
	DATABASE_CONFIG_PASSWORD_MASK,
	DatabaseConfigPasswordError,
	isLegacyPlaintextPassword,
	openDatabaseConfigPassword,
	sealDatabaseConfigPassword,
	sealPasswordField,
} from "@/lib/tenancy/db-config-password";

const { sealSecret } = require("../../../../prisma/encrypted-value");

const ORIGINAL_ENV = process.env;

beforeEach(() => {
	process.env = { ...ORIGINAL_ENV, SHIELD360_VAULT_ENCRYPTION_KEY: "test-key-a" };
	delete process.env.NEXTAUTH_SECRET;
});

afterAll(() => {
	process.env = ORIGINAL_ENV;
});

describe("sealDatabaseConfigPassword", () => {
	it("stores an enc:v1 value that does not contain the password", () => {
		const sealed = sealDatabaseConfigPassword("hunter2-secret");
		expect(sealed).toMatch(/^enc:v1:/);
		expect(sealed).not.toContain("hunter2-secret");
	});

	it("is idempotent on an already sealed value", () => {
		const sealed = sealDatabaseConfigPassword("hunter2-secret");
		expect(sealDatabaseConfigPassword(sealed)).toBe(sealed);
	});

	it("passes undefined, null and empty through", () => {
		expect(sealDatabaseConfigPassword(undefined)).toBeUndefined();
		expect(sealDatabaseConfigPassword(null)).toBeNull();
		expect(sealDatabaseConfigPassword("")).toBe("");
	});

	it("fails rather than store plaintext when no key is configured", () => {
		delete process.env.SHIELD360_VAULT_ENCRYPTION_KEY;
		expect(() => sealDatabaseConfigPassword("hunter2-secret")).toThrow(/encryption key/i);
	});
});

describe("sealPasswordField", () => {
	it("seals a password in the data", () => {
		const data: { password?: string | null } = { password: "pw" };
		sealPasswordField(data);
		expect(data.password).toMatch(/^enc:v1:/);
	});

	it("treats the API mask as unchanged and drops it", () => {
		const data: { password?: string | null } = { password: DATABASE_CONFIG_PASSWORD_MASK };
		sealPasswordField(data);
		expect("password" in data).toBe(false);
	});

	it("leaves an absent password absent", () => {
		const data: { password?: string | null } = { password: undefined };
		sealPasswordField(data);
		expect("password" in data).toBe(false);
	});
});

describe("openDatabaseConfigPassword", () => {
	it("decrypts a sealed password", () => {
		expect(openDatabaseConfigPassword(sealDatabaseConfigPassword("pw-123"))).toBe("pw-123");
	});

	it("returns legacy plaintext as it is", () => {
		expect(openDatabaseConfigPassword("legacy-plain")).toBe("legacy-plain");
		expect(isLegacyPlaintextPassword("legacy-plain")).toBe(true);
		expect(isLegacyPlaintextPassword(sealDatabaseConfigPassword("x"))).toBe(false);
		expect(isLegacyPlaintextPassword("")).toBe(false);
		expect(isLegacyPlaintextPassword(null)).toBe(false);
	});

	it("returns empty for no password", () => {
		expect(openDatabaseConfigPassword(null)).toBe("");
		expect(openDatabaseConfigPassword(undefined)).toBe("");
		expect(openDatabaseConfigPassword("")).toBe("");
	});

	it("fails clearly, without the value, when the key was rotated", () => {
		const sealed = sealDatabaseConfigPassword("pw-123");
		process.env.SHIELD360_VAULT_ENCRYPTION_KEY = "test-key-b";
		let error: unknown;
		try {
			openDatabaseConfigPassword(sealed);
		} catch (err) {
			error = err;
		}
		expect(error).toBeInstanceOf(DatabaseConfigPasswordError);
		expect(String((error as Error).message)).toMatch(/cannot be decrypted/);
		expect(String((error as Error).message)).not.toContain(sealed);
		expect(String((error as Error).message)).not.toContain("pw-123");
	});

	it("fails clearly when the key is missing, never connecting with the ciphertext", () => {
		const sealed = sealDatabaseConfigPassword("pw-123");
		delete process.env.SHIELD360_VAULT_ENCRYPTION_KEY;
		expect(() => openDatabaseConfigPassword(sealed)).toThrow(DatabaseConfigPasswordError);
	});

	it("falls back to NEXTAUTH_SECRET as the key, as utils/crypto does", () => {
		delete process.env.SHIELD360_VAULT_ENCRYPTION_KEY;
		process.env.NEXTAUTH_SECRET = "nextauth-key";
		expect(openDatabaseConfigPassword(sealDatabaseConfigPassword("pw-9"))).toBe("pw-9");
	});
});

describe("prisma/encrypted-value.js (seed and demo seeder)", () => {
	it("writes values the app decrypts", () => {
		const sealed = sealSecret("seed-password");
		expect(sealed).toMatch(/^enc:v1:/);
		expect(sealed).not.toContain("seed-password");
		expect(openDatabaseConfigPassword(sealed)).toBe("seed-password");
	});

	it("uses NEXTAUTH_SECRET when no vault key is set", () => {
		const sealed = sealSecret("seed-password", { NEXTAUTH_SECRET: "nextauth-key" });
		delete process.env.SHIELD360_VAULT_ENCRYPTION_KEY;
		process.env.NEXTAUTH_SECRET = "nextauth-key";
		expect(openDatabaseConfigPassword(sealed)).toBe("seed-password");
	});

	it("is idempotent and leaves empty values alone", () => {
		const sealed = sealSecret("seed-password");
		expect(sealSecret(sealed)).toBe(sealed);
		expect(sealSecret("")).toBe("");
		expect(sealSecret(undefined)).toBeUndefined();
	});

	it("leaves the value as legacy plaintext when there is no key, for the backfill to encrypt", () => {
		expect(sealSecret("seed-password", {})).toBe("seed-password");
	});
});

describe("prisma seed default database config", () => {
	it("stores the INIT_DB password encrypted", async () => {
		const { upsertDefaultDatabaseConfig } = require("../../../../prisma/seed-lib");
		const upsert = jest.fn(async () => ({ id: "cfg", projectId: "p", environment: "production", name: "Default DB" }));
		const ok = jest.fn(async () => ({}));
		const prisma = {
			databaseConfig: { findMany: jest.fn(async () => []), upsert },
			databaseConfigUser: { upsert: ok },
			projectEnvironment: { upsert: ok },
			telemetrySourceBinding: { upsert: ok, findUnique: jest.fn(async () => null) },
			connectorInstance: { upsert: ok },
		};
		await upsertDefaultDatabaseConfig(prisma, {
			userId: "u",
			projectId: "p",
			initDb: { username: "default", password: "init-secret", host: "clickhouse", port: "8123", database: "shield360" },
		});
		const { create } = (upsert.mock.calls[0] as any[])[0];
		expect(create.password).toMatch(/^enc:v1:/);
		expect(openDatabaseConfigPassword(create.password)).toBe("init-secret");
	});
});
