/**
 * SHIELD: auditor access and API keys. An Auditor's membership (read-only,
 * expiring) never backs an API key: a key whose creator is now only an
 * Auditor of the organisation owning the key's config is refused by the key
 * resolver (getAPIKeyInfo) behind /api/auth/verify-key and the SDK routes, a
 * member's key keeps working, and an Auditor cannot create a key (403).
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
		aPIKeys: { findFirst: jest.fn(), update: jest.fn(), create: jest.fn() },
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
// The key-creation route's wrappers are exercised elsewhere; here they pass
// through so the server-side refusal in generateAPIKey is what is tested.
jest.mock("@/lib/audit/route", () => ({ withAudit: (handler: unknown) => handler }));
jest.mock("@/lib/rbac/current", () => ({
	withCurrentOrganisationPermission: (_key: string, handler: unknown) => handler,
}));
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
import { POST as createKey } from "@/app/api/api-key/route";
import { resolveRequestAuth, MIDDLEWARE_DATABASE_CONFIG_HEADER } from "@/helpers/server/auth";
import { resolveSdkIntelligenceDatabaseConfig } from "@/helpers/server/sdk-intelligence";
import { getCompiledPrompt } from "@/lib/platform/prompt/compiled";
import { getSpecificPrompt } from "@/lib/platform/prompt/index";
import { getSecretsFromDatabaseId } from "@/lib/platform/vault";
import { dataCollector } from "@/lib/platform/common";
import { getCurrentUser } from "@/lib/session";
import { getDBConfigByUser } from "@/lib/db-config";
import { AUDITOR_ROLE_KEY } from "@/lib/rbac/catalog";
import getMessage from "@/constants/messages";

const MEMBER_KEY = "shield360-member-key";
const AUDITOR_KEY = "shield360-now-auditor-key";
const hash = (k: string) => crypto.createHash("sha256").update(k, "utf8").digest("hex");

const rows: Record<string, { id: string; databaseConfigId: string; createdByUserId: string }> = {
	[hash(MEMBER_KEY)]: { id: "key-member", databaseConfigId: "db-1", createdByUserId: "member" },
	// Created while a member; the creator is now only an Auditor of that organisation.
	[hash(AUDITOR_KEY)]: { id: "key-auditor", databaseConfigId: "db-1", createdByUserId: "auditor" },
};
// Memberships of the organisation owning db-1, by user, with their role.
const ROLES: Record<string, string> = { member: "member", auditor: AUDITOR_ROLE_KEY };

/** Applies the membership filter the resolver sends, as the database would. */
function userMatches(where: any): boolean {
	const role = ROLES[where.id];
	if (!role) return false;
	const membership = where.OR?.[0]?.organisations?.some;
	const roleFilter = membership?.role;
	if (roleFilter && typeof roleFilter === "object" && "not" in roleFilter) return role !== roleFilter.not;
	if (typeof roleFilter === "string") return role === roleFilter;
	return true;
}

function request(headers: Record<string, string>) {
	return { headers: new Headers(headers) } as unknown as Request;
}

beforeEach(() => {
	jest.clearAllMocks();
	(prisma.aPIKeys.findFirst as jest.Mock).mockImplementation(async ({ where }) =>
		where.apiKeyHash ? rows[where.apiKeyHash] ?? null : null
	);
	(prisma.aPIKeys.update as jest.Mock).mockResolvedValue({});
	(prisma.aPIKeys.create as jest.Mock).mockResolvedValue({});
	(prisma.user.findFirst as jest.Mock).mockImplementation(async ({ where }) =>
		userMatches(where) ? { id: where.id } : null
	);
	(getDBConfigByUser as jest.Mock).mockResolvedValue({ id: "db-1" });
});

describe("getAPIKeyInfo excludes Auditor memberships", () => {
	it("filters out the Auditor role inside the one membership query", async () => {
		await getAPIKeyInfo({ apiKey: MEMBER_KEY });
		expect(prisma.user.findFirst).toHaveBeenCalledTimes(1);
		const { where } = (prisma.user.findFirst as jest.Mock).mock.calls[0][0];
		expect(where.OR[0].organisations.some.role).toEqual({ not: AUDITOR_ROLE_KEY });
	});

	it("returns no key whose creator is now only an Auditor, and records no use", async () => {
		const [err, info] = await getAPIKeyInfo({ apiKey: AUDITOR_KEY });
		expect(err).toBeNull();
		expect(info).toBeNull();
		expect(prisma.aPIKeys.update).not.toHaveBeenCalled();
	});

	it("still returns a member's key", async () => {
		const [, info] = await getAPIKeyInfo({ apiKey: MEMBER_KEY });
		expect(info).toEqual(expect.objectContaining({ id: "key-member" }));
	});
});

describe("/api/auth/verify-key", () => {
	const call = (key: string) => verifyKey(request({ Authorization: `Bearer ${key}` }) as any);

	it("rejects a key whose creator is now only an Auditor", async () => {
		const res = await call(AUDITOR_KEY);
		expect(res.status).toBe(401);
		await expect(res.json()).resolves.toEqual({ valid: false });
	});

	it("accepts a member's key", async () => {
		const res = await call(MEMBER_KEY);
		expect(res.status).toBe(200);
		await expect(res.json()).resolves.toEqual({ valid: true, databaseConfigId: "db-1" });
	});
});

describe("key-only SDK routes", () => {
	it("telemetry (resolveRequestAuth) refuses the Auditor's key even with a bound config header", async () => {
		await expect(
			resolveRequestAuth(request({ Authorization: `Bearer ${AUDITOR_KEY}`, [MIDDLEWARE_DATABASE_CONFIG_HEADER]: "db-1" }))
		).resolves.toEqual(["Unauthorized", null]);
	});

	it("the SDK resolver refuses the Auditor's key and accepts a member's", async () => {
		const [, refused] = await resolveSdkIntelligenceDatabaseConfig(request({}), AUDITOR_KEY);
		expect(refused).toBeNull();
		const [err, resolved] = await resolveSdkIntelligenceDatabaseConfig(request({}), MEMBER_KEY);
		expect(err).toBeNull();
		expect(resolved?.databaseConfigId).toBe("db-1");
	});

	it("compiled prompts refuse the Auditor's key before reading any prompt", async () => {
		await expect(getCompiledPrompt({ apiKey: AUDITOR_KEY, name: "p" } as any)).rejects.toThrow();
		expect(getSpecificPrompt).not.toHaveBeenCalled();
	});

	it("vault secrets refuse the Auditor's key before reading any secret", async () => {
		await expect(getSecretsFromDatabaseId({ apiKey: AUDITOR_KEY } as any)).rejects.toThrow();
		expect(dataCollector).not.toHaveBeenCalled();
	});
});

describe("POST /api/api-key", () => {
	const post = (body: unknown) =>
		createKey(
			new Request("http://localhost/api/api-key", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: typeof body === "string" ? body : JSON.stringify(body),
			})
		);

	it("refuses an Auditor with 403 and creates nothing", async () => {
		(getCurrentUser as jest.Mock).mockResolvedValue({ id: "auditor", email: "a@example.com" });
		const res = await post({ name: "sdk" });
		expect(res.status).toBe(403);
		await expect(res.json()).resolves.toEqual({ error: getMessage().API_KEY_CREATE_NOT_ALLOWED });
		expect(prisma.aPIKeys.create).not.toHaveBeenCalled();
	});

	it("refuses somebody with no membership of the config's organization", async () => {
		(getCurrentUser as jest.Mock).mockResolvedValue({ id: "stranger", email: "s@example.com" });
		const res = await post({ name: "sdk" });
		expect(res.status).toBe(403);
		expect(prisma.aPIKeys.create).not.toHaveBeenCalled();
	});

	it("lets a member create a key", async () => {
		(getCurrentUser as jest.Mock).mockResolvedValue({ id: "member", email: "m@example.com" });
		const res = await post({ name: "sdk" });
		expect(res.status).toBe(200);
		expect(prisma.aPIKeys.create).toHaveBeenCalledTimes(1);
		expect(prisma.aPIKeys.create).toHaveBeenCalledWith({
			data: expect.objectContaining({ databaseConfigId: "db-1", createdByUserId: "member" }),
		});
	});

	it("returns 400 for malformed JSON", async () => {
		(getCurrentUser as jest.Mock).mockResolvedValue({ id: "member", email: "m@example.com" });
		const res = await post("{not json");
		expect(res.status).toBe(400);
		expect(prisma.aPIKeys.create).not.toHaveBeenCalled();
	});
});
