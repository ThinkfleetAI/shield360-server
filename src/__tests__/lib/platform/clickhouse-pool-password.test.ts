/**
 * @jest-environment node
 *
 * The ClickHouse pool is where a database config's password is opened: the
 * client gets the plaintext, a legacy plaintext row still connects, and a
 * password that cannot be decrypted stops the connection instead of sending
 * the ciphertext (or nothing) as the password.
 */
jest.mock("@clickhouse/client", () => ({
	createClient: jest.fn(() => ({ close: jest.fn(async () => undefined), ping: jest.fn(async () => ({ success: true })) })),
}));

import createClickhousePool, { closeClickhousePools } from "@/lib/platform/clickhouse/clickhouse-client";
import { createClient } from "@clickhouse/client";
import type { DatabaseConfig } from "@prisma/client";
import { DatabaseConfigPasswordError, sealDatabaseConfigPassword } from "@/lib/tenancy/db-config-password";

const ORIGINAL_ENV = process.env;

const config = (password: string | null, id = "cfg-pw") =>
	({
		id,
		name: "prod",
		host: "http://clickhouse",
		port: "8123",
		database: "shield360",
		username: "shield360",
		password,
		query: "",
		updatedAt: new Date("2026-10-10T00:00:00Z"),
	}) as unknown as DatabaseConfig;

beforeEach(() => {
	process.env = { ...ORIGINAL_ENV, SHIELD360_VAULT_ENCRYPTION_KEY: "pool-key" };
});

afterEach(async () => {
	await closeClickhousePools();
	(createClient as jest.Mock).mockClear();
});

afterAll(() => {
	process.env = ORIGINAL_ENV;
});

async function passwordSentFor(dbConfig: DatabaseConfig): Promise<string> {
	const pool = createClickhousePool(dbConfig);
	await pool.release(await pool.acquire());
	return (createClient as jest.Mock).mock.calls[0][0].password;
}

describe("ClickHouse pool password", () => {
	it("connects with the decrypted password", async () => {
		expect(await passwordSentFor(config(sealDatabaseConfigPassword("rw-secret")))).toBe("rw-secret");
	});

	it("connects with a legacy plaintext password", async () => {
		expect(await passwordSentFor(config("legacy-secret", "cfg-legacy"))).toBe("legacy-secret");
	});

	it("connects without a password when none is stored", async () => {
		expect(await passwordSentFor(config(null, "cfg-none"))).toBe("");
	});

	it("refuses to build a pool when the key cannot decrypt the password", () => {
		const sealed = sealDatabaseConfigPassword("rw-secret");
		process.env.SHIELD360_VAULT_ENCRYPTION_KEY = "rotated-key";
		expect(() => createClickhousePool(config(sealed, "cfg-rotated"))).toThrow(DatabaseConfigPasswordError);
		expect(createClient).not.toHaveBeenCalled();
	});
});
