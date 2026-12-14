/**
 * @jest-environment node
 */
// SHIELD: the API-key binding counts only when a live key backs it.
const mockGetAPIKeyInfo = jest.fn();
jest.mock("@/lib/platform/api-keys", () => ({
	getAPIKeyInfo: (...args: unknown[]) => mockGetAPIKeyInfo(...args),
}));

import {
	bearerToken,
	getVerifiedApiKey,
	getVerifiedApiKeyDatabaseConfigId,
} from "@/helpers/server/api-key-binding";

const request = (headers: Record<string, string>) => new Request("http://x/api/vault/get-secrets", { headers });

beforeEach(() => {
	mockGetAPIKeyInfo.mockReset();
	mockGetAPIKeyInfo.mockImplementation(async ({ apiKey }: { apiKey: string }) =>
		apiKey === "key-a" ? [null, { id: "k1", name: "CI", createdByUserId: "u1", databaseConfigId: "config-a" }] : [null, null]
	);
});

describe("getVerifiedApiKeyDatabaseConfigId", () => {
	it("returns the binding when the Bearer key is bound to it", async () => {
		await expect(
			getVerifiedApiKeyDatabaseConfigId(request({ authorization: "Bearer key-a", "x-database-config-id": "config-a" }))
		).resolves.toBe("config-a");
	});

	it.each([
		["a key for config A naming config B", { authorization: "Bearer key-a", "x-database-config-id": "config-b" }],
		["no key and a forged header", { "x-database-config-id": "config-a" }],
		["an unknown key", { authorization: "Bearer stolen", "x-database-config-id": "config-a" }],
		["an empty Bearer", { authorization: "Bearer    ", "x-database-config-id": "config-a" }],
		["a Basic credential", { authorization: "Basic a2V5LWE=", "x-database-config-id": "config-a" }],
		["a key and no header", { authorization: "Bearer key-a" }],
	])("refuses %s", async (_label, headers) => {
		await expect(getVerifiedApiKeyDatabaseConfigId(request(headers as Record<string, string>))).resolves.toBeUndefined();
	});

	it("refuses when the key lookup fails or throws", async () => {
		mockGetAPIKeyInfo.mockResolvedValueOnce(["db down", null]);
		await expect(
			getVerifiedApiKeyDatabaseConfigId(request({ authorization: "Bearer key-a", "x-database-config-id": "config-a" }))
		).resolves.toBeUndefined();
		mockGetAPIKeyInfo.mockRejectedValueOnce(new Error("boom"));
		await expect(
			getVerifiedApiKeyDatabaseConfigId(request({ authorization: "Bearer key-a", "x-database-config-id": "config-a" }))
		).resolves.toBeUndefined();
	});

	it("accepts a headers store as well as a request, and nothing without headers", async () => {
		const store = new Headers({ authorization: "Bearer key-a", "x-database-config-id": "config-a" });
		await expect(getVerifiedApiKeyDatabaseConfigId(store)).resolves.toBe("config-a");
		await expect(getVerifiedApiKeyDatabaseConfigId(undefined)).resolves.toBeUndefined();
		await expect(getVerifiedApiKeyDatabaseConfigId({} as Request)).resolves.toBeUndefined();
	});

	it("looks the key up once per request however many callers ask", async () => {
		const req = request({ authorization: "Bearer key-a", "x-database-config-id": "config-a" });
		await Promise.all([getVerifiedApiKey(req), getVerifiedApiKeyDatabaseConfigId(req), getVerifiedApiKey(req)]);
		expect(mockGetAPIKeyInfo).toHaveBeenCalledTimes(1);
	});

	it("returns the key record for attribution", async () => {
		const key = await getVerifiedApiKey(request({ authorization: "Bearer key-a", "x-database-config-id": "config-a" }));
		expect(key).toMatchObject({ id: "k1", createdByUserId: "u1", databaseConfigId: "config-a" });
	});
});

describe("bearerToken", () => {
	it("reads either header spelling and trims", () => {
		expect(bearerToken({ get: (n) => (n === "Authorization" ? "Bearer  abc " : null) })).toBe("abc");
		expect(bearerToken({ get: () => "Bearer " })).toBeUndefined();
		expect(bearerToken(undefined)).toBeUndefined();
	});
});
