/**
 * @jest-environment node
 *
 * SHIELD: credential fingerprints — vault matching. A secret a guard finds is
 * linked to the vault entry it is when both fingerprint the same under the
 * same tenant's key; never across tenants, never for external references.
 */
const mockDataCollector = jest.fn();
jest.mock("@/lib/platform/common", () => ({ dataCollector: (...args: unknown[]) => mockDataCollector(...args) }));

import { readFileSync } from "fs";
import { join } from "path";
import { encryptValue } from "@/utils/crypto";
import { fingerprintValue } from "@/lib/platform/retention/sensitive";
import { invalidateVaultFingerprints, vaultFingerprintsFor, vaultFingerprintsOf } from "@/lib/platform/vault/fingerprints";

const OPENAI_KEY = "sk-" + "proj-" + "Ab3dEf6hIj9kLm2nOp5qRs8tUv1wXy4z";
const REFERENCE = 'shield360-ref:v1:{"store":"s1","name":"prod/db"}';

beforeAll(() => {
	process.env.SHIELD360_VAULT_ENCRYPTION_KEY = process.env.SHIELD360_VAULT_ENCRYPTION_KEY || "test-vault-key";
});

beforeEach(() => {
	mockDataCollector.mockReset();
	invalidateVaultFingerprints();
});

describe("vaultFingerprintsOf", () => {
	it("matches the fingerprint a guard reports for the same value, with the guard-core conformance vector", () => {
		const { key, cases } = JSON.parse(readFileSync(join(__dirname, "../../../../../../../sdk/guard-core/testdata/fingerprints.json"), "utf8"));
		const vector = cases.find((c: { kind: string }) => c.kind === "api_key");
		const map = vaultFingerprintsOf(key, [{ id: "s-1", key: "OPENAI_API_KEY", value: vector.value }]);
		expect(map.get(vector.fingerprint)).toEqual({ id: "s-1", name: "OPENAI_API_KEY" });
	});

	it("matches a password however it was assigned, and a bearer token behind its scheme", () => {
		const map = vaultFingerprintsOf("k", [
			{ id: "p", key: "DB_PASSWORD", value: "s3cr3t=with=equals" },
			{ id: "t", key: "SERVICE_TOKEN", value: "abcdefghijklmnop0123" },
		]);
		expect(map.get(fingerprintValue("k", "password", "DB_PASSWORD='s3cr3t=with=equals'"))?.id).toBe("p");
		expect(map.get(fingerprintValue("k", "token", "Bearer abcdefghijklmnop0123"))?.id).toBe("t");
	});

	it("never matches across tenants: another tenant's key gives other fingerprints", () => {
		const tenantA = vaultFingerprintsOf("key-a", [{ id: "s-1", key: "OPENAI_API_KEY", value: OPENAI_KEY }]);
		const reportedInB = fingerprintValue("key-b", "api_key", OPENAI_KEY);
		expect(tenantA.get(reportedInB)).toBeUndefined();
		expect(tenantA.get(fingerprintValue("key-a", "api_key", OPENAI_KEY))?.id).toBe("s-1");
	});

	it("skips external references, empty values, and everything without a key", () => {
		expect(vaultFingerprintsOf("k", [{ id: "r", key: "REF", value: REFERENCE }, { id: "e", key: "EMPTY", value: "" }]).size).toBe(0);
		expect(vaultFingerprintsOf("", [{ id: "s", key: "X", value: OPENAI_KEY }]).size).toBe(0);
	});

	it("keeps references only, never a value", () => {
		const map = vaultFingerprintsOf("k", [{ id: "s-1", key: "OPENAI_API_KEY", value: OPENAI_KEY }]);
		expect(JSON.stringify(Array.from(map.entries()))).not.toContain(OPENAI_KEY.slice(8, 20));
	});
});

describe("vaultFingerprintsFor", () => {
	it("reads the tenant's own vault, decrypts, caches, and recomputes after a change", async () => {
		mockDataCollector.mockResolvedValue({ data: [{ id: "s-1", key: "OPENAI_API_KEY", value: encryptValue(OPENAI_KEY) }] });
		const first = await vaultFingerprintsFor("tenant-a", "key-a");
		expect(first.get(fingerprintValue("key-a", "api_key", OPENAI_KEY))?.name).toBe("OPENAI_API_KEY");
		expect(mockDataCollector).toHaveBeenCalledWith(expect.objectContaining({ query: expect.stringContaining("shield360_vault") }), "query", "tenant-a");

		await vaultFingerprintsFor("tenant-a", "key-a");
		expect(mockDataCollector).toHaveBeenCalledTimes(1);

		invalidateVaultFingerprints();
		mockDataCollector.mockResolvedValue({ data: [] });
		expect((await vaultFingerprintsFor("tenant-a", "key-a")).size).toBe(0);
		expect(mockDataCollector).toHaveBeenCalledTimes(2);
	});

	it("keeps tenants apart and matches nothing when the vault cannot be read", async () => {
		mockDataCollector.mockImplementation((_q: unknown, _t: unknown, tenant: string) =>
			tenant === "tenant-a" ? Promise.resolve({ data: [{ id: "s-1", key: "K", value: encryptValue(OPENAI_KEY) }] }) : Promise.reject(new Error("down"))
		);
		const a = await vaultFingerprintsFor("tenant-a", "key");
		const b = await vaultFingerprintsFor("tenant-b", "key");
		expect(a.size).toBeGreaterThan(0);
		expect(b.size).toBe(0);
	});
});
