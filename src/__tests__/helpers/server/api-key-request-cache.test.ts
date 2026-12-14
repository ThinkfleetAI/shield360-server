/**
 * @jest-environment node
 */
// SHIELD: one Bearer request, one key lookup in the route and one lastUsedAt
// write. A route's `request` and the `headers()` store are different objects
// for the same request, so a cache keyed per object looked the key up (and
// recorded its use) once for each. The lookup is now shared per request,
// keyed by the request's own headers() store and the key's hash, and only
// /api/auth/verify-key, which middleware calls first, records use.
import crypto from "crypto";

let mockScope: object | undefined;
jest.mock("next/headers", () => ({
	headers: () => {
		if (!mockScope) throw new Error("outside a request");
		return mockScope;
	},
}));
jest.mock("next/server", () => ({
	NextResponse: {
		json: (body: unknown, init?: { status?: number }) => ({
			status: init?.status ?? 200,
			json: async () => body,
		}),
	},
}));
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		aPIKeys: { findFirst: jest.fn(), update: jest.fn() },
		user: { findFirst: jest.fn() },
	},
}));
jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn() }));
jest.mock("@/lib/db-config", () => ({
	getDBConfigByUser: jest.fn(),
	getDBConfigByIdInternal: jest.fn(),
}));
jest.mock("@/lib/organisation", () => ({ getCurrentOrganisation: jest.fn() }));
jest.mock("@/lib/billing/usage-recorder", () => ({ recordOrganisationUsageEvent: jest.fn() }));
jest.mock("@/lib/offboarding/lifecycle", () => ({
	isDatabaseConfigReadOnly: jest.fn().mockResolvedValue(false),
}));
jest.mock("@/lib/telemetry-source", () => ({ resolveSignalSource: jest.fn() }));

import prisma from "@/lib/prisma";
import { GET as verifyKey } from "@/app/api/auth/verify-key/route";
import {
	getAPIKeyInfoForRequest,
	getVerifiedApiKey,
	getVerifiedApiKeyDatabaseConfigId,
} from "@/helpers/server/api-key-binding";
import { resolveSdkIntelligenceDatabaseConfig } from "@/helpers/server/sdk-intelligence";

const KEY_A = "shield360-key-a";
const KEY_B = "shield360-key-b";
const hash = (k: string) => crypto.createHash("sha256").update(k, "utf8").digest("hex");
const rows: Record<string, { id: string; databaseConfigId: string; createdByUserId: string; lastUsedAt: Date | null }> = {
	[hash(KEY_A)]: { id: "key-a", databaseConfigId: "db-a", createdByUserId: "u1", lastUsedAt: null },
	[hash(KEY_B)]: { id: "key-b", databaseConfigId: "db-b", createdByUserId: "u1", lastUsedAt: null },
};

const findKey = prisma.aPIKeys.findFirst as jest.Mock;
const writeKey = prisma.aPIKeys.update as jest.Mock;

function bearerHeaders(key: string, bound: string) {
	return new Headers({ authorization: `Bearer ${key}`, "x-database-config-id": bound });
}

beforeEach(() => {
	jest.clearAllMocks();
	mockScope = undefined;
	findKey.mockImplementation(async ({ where }) => rows[where.apiKeyHash] ?? null);
	writeKey.mockResolvedValue({});
	(prisma.user.findFirst as jest.Mock).mockResolvedValue({ id: "u1" });
});

describe("one Bearer request", () => {
	it("verifies in middleware with one lookup and one write, then looks up once in the route", async () => {
		// Middleware's own subrequest to /api/auth/verify-key.
		const verify = await verifyKey({ headers: new Headers({ authorization: `Bearer ${KEY_A}` }) } as any);
		expect(await verify.json()).toEqual({ valid: true, databaseConfigId: "db-a" });
		expect(findKey).toHaveBeenCalledTimes(1);
		expect(writeKey).toHaveBeenCalledTimes(1);

		// The route: its Request and the headers() store are different objects.
		mockScope = bearerHeaders(KEY_A, "db-a");
		const request = new Request("http://x/api/vault/get-secrets", { headers: bearerHeaders(KEY_A, "db-a") });
		const [fromRequest, fromStore, sdk, configId] = await Promise.all([
			getVerifiedApiKey(request),
			getVerifiedApiKey(mockScope as Headers),
			resolveSdkIntelligenceDatabaseConfig(request, KEY_A),
			getVerifiedApiKeyDatabaseConfigId(request),
		]);
		await getAPIKeyInfoForRequest(KEY_A);

		expect(fromRequest?.id).toBe("key-a");
		expect(fromStore?.id).toBe("key-a");
		expect(sdk[1]?.databaseConfigId).toBe("db-a");
		expect(configId).toBe("db-a");
		expect(findKey).toHaveBeenCalledTimes(2);
		expect(writeKey).toHaveBeenCalledTimes(1);
	});

	it("never reuses a lookup for a different key in the same request", async () => {
		mockScope = bearerHeaders(KEY_A, "db-a");
		const [, a] = await getAPIKeyInfoForRequest(KEY_A);
		const [, b] = await getAPIKeyInfoForRequest(KEY_B);
		expect(a?.id).toBe("key-a");
		expect(b?.id).toBe("key-b");
		expect(findKey).toHaveBeenCalledTimes(2);
	});

	it("looks up again in the next request", async () => {
		mockScope = bearerHeaders(KEY_A, "db-a");
		await getAPIKeyInfoForRequest(KEY_A);
		mockScope = bearerHeaders(KEY_A, "db-a");
		await getAPIKeyInfoForRequest(KEY_A);
		expect(findKey).toHaveBeenCalledTimes(2);
		expect(writeKey).not.toHaveBeenCalled();
	});

	it("still refuses a key bound to another config, from the shared lookup", async () => {
		mockScope = bearerHeaders(KEY_A, "db-b");
		const request = new Request("http://x/api/vault/get-secrets", { headers: bearerHeaders(KEY_A, "db-b") });
		await expect(getVerifiedApiKeyDatabaseConfigId(request)).resolves.toBeUndefined();
		await expect(getVerifiedApiKeyDatabaseConfigId(mockScope as Headers)).resolves.toBeUndefined();
		expect(findKey).toHaveBeenCalledTimes(1);
	});

	it("outside a request, looks up per call without recording use", async () => {
		await getAPIKeyInfoForRequest(KEY_A);
		await getAPIKeyInfoForRequest(KEY_A);
		expect(findKey).toHaveBeenCalledTimes(2);
		expect(writeKey).not.toHaveBeenCalled();
	});
});
