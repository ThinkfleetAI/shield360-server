/**
 * SHIELD: an API key works only while its creator is still a member of the
 * organisation that owns the key's database config. These tests run the real
 * key resolver (getAPIKeyInfo) behind the paths that authenticate by key:
 * /api/auth/verify-key (which the middleware calls for every Bearer request),
 * resolveRequestAuth (telemetry, chat, guard, collector routes), and the
 * SDK resolver plus library calls behind /api/prompt/get-compiled and
 * /api/vault/get-secrets.
 */
import crypto from "crypto";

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
// Prompt library collaborators: only reached when the key is accepted.
jest.mock("@/helpers/server/prompt", () => ({
	validatePromptCompiledInput: jest.fn(() => ({ success: true })),
}));
jest.mock("@/lib/platform/prompt/index", () => ({ getSpecificPrompt: jest.fn() }));
jest.mock("@/lib/platform/prompt/version", () => ({ updateDownloadDetails: jest.fn() }));
// Vault library collaborators.
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn() }));
jest.mock("@/lib/platform/alerts/signals", () => ({ emitManagementAlertSignalSafe: jest.fn() }));
jest.mock("@/lib/platform/connectors/datasource/http/secret", () => ({
	invalidateSourceSecretCache: jest.fn(),
}));
jest.mock("@/lib/platform/vault/fingerprints", () => ({ invalidateVaultFingerprints: jest.fn() }));

import prisma from "@/lib/prisma";
import { getAPIKeyInfo } from "@/lib/platform/api-keys";
import { GET as verifyKey } from "@/app/api/auth/verify-key/route";
import { resolveRequestAuth, MIDDLEWARE_DATABASE_CONFIG_HEADER } from "@/helpers/server/auth";
import { resolveSdkIntelligenceDatabaseConfig } from "@/helpers/server/sdk-intelligence";
import { getCompiledPrompt } from "@/lib/platform/prompt/compiled";
import { getSpecificPrompt } from "@/lib/platform/prompt/index";
import { getSecretsFromDatabaseId } from "@/lib/platform/vault";
import { dataCollector } from "@/lib/platform/common";

const MEMBER_KEY = "shield360-member-key";
const REMOVED_KEY = "shield360-removed-key";
const hash = (k: string) => crypto.createHash("sha256").update(k, "utf8").digest("hex");

const rows: Record<string, { id: string; databaseConfigId: string; createdByUserId: string }> = {
	[hash(MEMBER_KEY)]: { id: "key-member", databaseConfigId: "db-1", createdByUserId: "member" },
	[hash(REMOVED_KEY)]: { id: "key-removed", databaseConfigId: "db-1", createdByUserId: "removed" },
};
// Who still belongs to the organisation owning db-1.
const MEMBERS = new Set(["member"]);

function request(headers: Record<string, string>) {
	const h = new Headers(headers);
	return { headers: h } as unknown as Request;
}

beforeEach(() => {
	jest.clearAllMocks();
	(prisma.aPIKeys.findFirst as jest.Mock).mockImplementation(async ({ where }) =>
		where.apiKeyHash ? rows[where.apiKeyHash] ?? null : null
	);
	(prisma.aPIKeys.update as jest.Mock).mockResolvedValue({});
	(prisma.user.findFirst as jest.Mock).mockImplementation(async ({ where }) =>
		MEMBERS.has(where.id) ? { id: where.id } : null
	);
});

describe("getAPIKeyInfo membership check", () => {
	it("checks membership of the organization that owns the key's config, in one query", async () => {
		const [err, info] = await getAPIKeyInfo({ apiKey: MEMBER_KEY });
		expect(err).toBeNull();
		expect(info).toEqual(expect.objectContaining({ id: "key-member" }));
		expect(prisma.user.findFirst).toHaveBeenCalledTimes(1);
		expect(prisma.user.findFirst).toHaveBeenCalledWith({
			where: {
				id: "member",
				OR: [
					{
						organisations: {
							some: {
								// SHIELD: an Auditor's membership never backs a key.
								role: { not: "auditor" },
								organisation: {
									projects: { some: { databaseConfigs: { some: { id: "db-1" } } } },
								},
							},
						},
					},
					{ dbConfigs: { some: { databaseConfigId: "db-1", databaseConfig: { projectId: null } } } },
				],
			},
			select: { id: true },
		});
	});

	it("returns no key for a removed member and does not record use", async () => {
		const [err, info] = await getAPIKeyInfo({ apiKey: REMOVED_KEY });
		expect(err).toBeNull();
		expect(info).toBeNull();
		expect(prisma.aPIKeys.update).not.toHaveBeenCalled();
	});

	it("rejects a legacy plaintext key whose creator was removed", async () => {
		(prisma.aPIKeys.findFirst as jest.Mock).mockImplementation(async ({ where }) =>
			where.apiKey === "shield360-legacy"
				? { id: "key-legacy", apiKey: "shield360-legacy", databaseConfigId: "db-1", createdByUserId: "removed" }
				: null
		);
		const [, info] = await getAPIKeyInfo({ apiKey: "shield360-legacy" });
		expect(info).toBeNull();
	});
});

describe("/api/auth/verify-key", () => {
	const call = (key: string) =>
		verifyKey(request({ Authorization: `Bearer ${key}` }) as any);

	it("accepts a current member's key", async () => {
		const res = await call(MEMBER_KEY);
		expect(res.status).toBe(200);
		await expect(res.json()).resolves.toEqual({ valid: true, databaseConfigId: "db-1" });
	});

	it("rejects a removed member's key", async () => {
		const res = await call(REMOVED_KEY);
		expect(res.status).toBe(401);
		await expect(res.json()).resolves.toEqual({ valid: false });
	});
});

describe("resolveRequestAuth (telemetry and other dual-auth routes)", () => {
	const call = (key: string, bound = "db-1") =>
		resolveRequestAuth(
			request({ Authorization: `Bearer ${key}`, [MIDDLEWARE_DATABASE_CONFIG_HEADER]: bound })
		);

	it("accepts a current member's key", async () => {
		await expect(call(MEMBER_KEY)).resolves.toEqual([
			null,
			{ databaseConfigId: "db-1", userId: "member", via: "apiKey" },
		]);
	});

	it("rejects a removed member's key even with a bound config header", async () => {
		await expect(call(REMOVED_KEY)).resolves.toEqual(["Unauthorized", null]);
	});
});

describe("SDK routes: /api/prompt/get-compiled and /api/vault/get-secrets", () => {
	it("the shared SDK resolver refuses a removed member's key", async () => {
		const [err, resolved] = await resolveSdkIntelligenceDatabaseConfig(request({}), REMOVED_KEY);
		expect(resolved).toBeNull();
		expect(err).toBeTruthy();
	});

	it("the shared SDK resolver accepts a current member's key", async () => {
		const [err, resolved] = await resolveSdkIntelligenceDatabaseConfig(request({}), MEMBER_KEY);
		expect(err).toBeNull();
		expect(resolved?.databaseConfigId).toBe("db-1");
	});

	it("compiled prompts refuse a removed member's key before reading any prompt", async () => {
		await expect(getCompiledPrompt({ apiKey: REMOVED_KEY, name: "p" } as any)).rejects.toThrow();
		expect(getSpecificPrompt).not.toHaveBeenCalled();
	});

	it("vault secrets refuse a removed member's key before reading any secret", async () => {
		await expect(getSecretsFromDatabaseId({ apiKey: REMOVED_KEY } as any)).rejects.toThrow();
		expect(dataCollector).not.toHaveBeenCalled();
	});
});
