/**
 * @jest-environment node
 *
 * Export and deletion connect with the config's decrypted password.
 */
jest.mock("server-only", () => ({}));
const query = jest.fn(async () => ({ json: async () => [] }));
jest.mock("@clickhouse/client", () => ({
	createClient: jest.fn(() => ({ query, close: jest.fn(async () => undefined) })),
}));

import { createClient } from "@clickhouse/client";
import { chRows } from "@/lib/offboarding/clickhouse";
import { DatabaseConfigPasswordError, sealDatabaseConfigPassword } from "@/lib/tenancy/db-config-password";

const ORIGINAL_ENV = process.env;
beforeEach(() => {
	process.env = { ...ORIGINAL_ENV, SHIELD360_VAULT_ENCRYPTION_KEY: "offboarding-key" };
	(createClient as jest.Mock).mockClear();
});
afterAll(() => {
	process.env = ORIGINAL_ENV;
});

const target = (password: string | null) => ({ host: "clickhouse", port: "8123", database: "t1", username: "u", password });

it("opens a sealed password", async () => {
	await chRows(target(sealDatabaseConfigPassword("rw-secret")), "SELECT 1");
	expect((createClient as jest.Mock).mock.calls[0][0].password).toBe("rw-secret");
});

it("passes legacy plaintext through", async () => {
	await chRows(target("legacy"), "SELECT 1");
	expect((createClient as jest.Mock).mock.calls[0][0].password).toBe("legacy");
});

it("does not connect when the password cannot be decrypted", async () => {
	const sealed = sealDatabaseConfigPassword("rw-secret");
	process.env.SHIELD360_VAULT_ENCRYPTION_KEY = "other-key";
	await expect(chRows(target(sealed), "SELECT 1")).rejects.toBeInstanceOf(DatabaseConfigPasswordError);
	expect(createClient).not.toHaveBeenCalled();
});
