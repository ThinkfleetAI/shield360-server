/**
 * @jest-environment node
 */
// SHIELD: per-person OAuth — the sign-in is bound to the person and tenant
// that started it, tokens are stored only encrypted, refreshed when they
// lapse, and a call without a proven person never gets anyone's token.

process.env.SHIELD360_VAULT_ENCRYPTION_KEY = "test-key-for-user-oauth";

jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		toolResource: { findFirst: jest.fn() },
		gatewayUserConnection: { findFirst: jest.fn(), findMany: jest.fn(), upsert: jest.fn(), update: jest.fn(), deleteMany: jest.fn() },
	},
}));
jest.mock("@/lib/platform/agent-gateway/http", () => ({ gatewayJson: jest.fn() }));

import { createHash } from "crypto";
import prisma from "@/lib/prisma";
import { gatewayJson } from "@/lib/platform/agent-gateway/http";
import { decryptValue, encryptValue } from "@/utils/crypto";
import {
	USER_OAUTH_COOKIE,
	UserConnectionRequired,
	disconnectUser,
	finishUserSignIn,
	startUserSignIn,
	userAuthHeaders,
} from "@/lib/platform/agent-gateway/user-oauth";

const db = prisma as unknown as { toolResource: Record<string, jest.Mock>; gatewayUserConnection: Record<string, jest.Mock> };
const fetchJson = gatewayJson as jest.Mock;

const RESOURCE = {
	id: "res1",
	databaseConfigId: "tenant-a",
	name: "GitHub",
	settings: {
		oauthAuthorizeUrl: "https://github.example/login/oauth/authorize",
		oauthTokenUrl: "https://github.example/login/oauth/access_token",
		oauthClientId: "client-1",
		oauthScopes: "repo",
	},
};
const secret = async () => "client-secret";
const NOW = new Date("2026-11-04T12:00:00Z");

beforeEach(() => {
	jest.clearAllMocks();
	db.toolResource.findFirst.mockResolvedValue(RESOURCE);
});

const startRequest = () => new Request("https://app.example/api/agent-access/mcp-services/res1/connect", { headers: { host: "app.example", "x-forwarded-proto": "https" } });

async function started(userId = "u1", tenantId = "tenant-a") {
	const { location, cookie } = await startUserSignIn(startRequest(), tenantId, userId, "res1");
	const url = new URL(location);
	const cookieValue = cookie.split(";")[0];
	return { url, cookie, cookieValue, state: url.searchParams.get("state") || "" };
}

const callback = (query: string, cookieValue: string) =>
	new Request(`https://app.example/api/agent-access/oauth/callback?${query}`, { headers: { cookie: cookieValue } });

describe("starting a connection", () => {
	it("sends the person to the provider with PKCE and binds the attempt in an http-only cookie", async () => {
		const { url, cookie } = await started();
		expect(url.origin + url.pathname).toBe("https://github.example/login/oauth/authorize");
		expect(url.searchParams.get("client_id")).toBe("client-1");
		expect(url.searchParams.get("redirect_uri")).toBe("https://app.example/api/agent-access/oauth/callback");
		expect(url.searchParams.get("code_challenge_method")).toBe("S256");
		expect(url.searchParams.get("scope")).toBe("repo");
		expect(cookie).toMatch(new RegExp(`^${USER_OAUTH_COOKIE}=`));
		expect(cookie).toContain("HttpOnly");
		expect(cookie).toContain("Secure");
		expect(cookie).toContain("Path=/api/agent-access/oauth");
		expect(db.toolResource.findFirst).toHaveBeenCalledWith({ where: { id: "res1", databaseConfigId: "tenant-a" } });
	});

	it("refuses a service that does not use per-person sign-in, or is another tenant's", async () => {
		db.toolResource.findFirst.mockResolvedValue({ ...RESOURCE, settings: {} });
		await expect(startUserSignIn(startRequest(), "tenant-a", "u1", "res1")).rejects.toThrow(/does not use per-person sign-in/);
		db.toolResource.findFirst.mockResolvedValue(null);
		await expect(startUserSignIn(startRequest(), "tenant-b", "u1", "res1")).rejects.toThrow(/does not use per-person sign-in/);
	});
});

describe("finishing a connection", () => {
	it("trades the code with the PKCE verifier and stores only encrypted tokens", async () => {
		const { url, cookieValue, state } = await started();
		fetchJson.mockResolvedValue({ access_token: "gho_access", refresh_token: "ghr_refresh", expires_in: 3600, scope: "repo" });
		await expect(finishUserSignIn(callback(`code=abc&state=${state}`, cookieValue), "u1", "tenant-a", secret)).resolves.toEqual({ resourceId: "res1", name: "GitHub" });

		const [tokenUrl, init] = fetchJson.mock.calls[0];
		expect(tokenUrl).toBe("https://github.example/login/oauth/access_token");
		const body = new URLSearchParams(init.body);
		expect(body.get("grant_type")).toBe("authorization_code");
		expect(body.get("client_secret")).toBe("client-secret");
		// The verifier sent matches the challenge the provider was given.
		expect(createHash("sha256").update(body.get("code_verifier") || "").digest("base64url")).toBe(url.searchParams.get("code_challenge"));

		const saved = db.gatewayUserConnection.upsert.mock.calls[0][0];
		expect(saved.where).toEqual({ resourceId_userId: { resourceId: "res1", userId: "u1" } });
		expect(JSON.stringify(saved)).not.toContain("gho_access");
		expect(JSON.stringify(saved)).not.toContain("ghr_refresh");
		expect(decryptValue(saved.create.accessToken)).toBe("gho_access");
		expect(saved.create).toMatchObject({ databaseConfigId: "tenant-a", userId: "u1" });
	});

	it("refuses a callback for someone else's sign-in, another tenant, a wrong state or none started", async () => {
		const { cookieValue, state } = await started("u1", "tenant-a");
		await expect(finishUserSignIn(callback(`code=abc&state=${state}`, cookieValue), "u2", "tenant-a", secret)).rejects.toThrow(/someone else/);
		await expect(finishUserSignIn(callback(`code=abc&state=${state}`, cookieValue), "u1", "tenant-b", secret)).rejects.toThrow(/someone else/);
		await expect(finishUserSignIn(callback("code=abc&state=forged", cookieValue), "u1", "tenant-a", secret)).rejects.toThrow(/could not be verified/);
		await expect(finishUserSignIn(callback(`code=abc&state=${state}`, ""), "u1", "tenant-a", secret)).rejects.toThrow(/not started here/);
		await expect(finishUserSignIn(callback(`code=abc&state=${state}`, `${USER_OAUTH_COOKIE}=tampered`), "u1", "tenant-a", secret)).rejects.toThrow(/not started here/);
		expect(fetchJson).not.toHaveBeenCalled();
		expect(db.gatewayUserConnection.upsert).not.toHaveBeenCalled();
	});

	it("reports a declined sign-in and stores nothing", async () => {
		const { cookieValue, state } = await started();
		await expect(finishUserSignIn(callback(`error=access_denied&state=${state}`, cookieValue), "u1", "tenant-a", secret)).rejects.toThrow(/declined/);
		expect(db.gatewayUserConnection.upsert).not.toHaveBeenCalled();
	});
});

describe("calling as the person", () => {
	const connection = (overrides: Record<string, unknown> = {}) => ({
		id: "c1",
		accessToken: encryptValue("gho_access"),
		refreshToken: encryptValue("ghr_refresh"),
		expiresAt: new Date(NOW.getTime() + 3_600_000),
		...overrides,
	});

	it("never uses anyone's token without a proven person", async () => {
		await expect(userAuthHeaders(RESOURCE, null, secret, NOW)).rejects.toBeInstanceOf(UserConnectionRequired);
		await expect(userAuthHeaders(RESOURCE, undefined, secret, NOW)).rejects.toThrow(/does not know which person/);
		expect(db.gatewayUserConnection.findFirst).not.toHaveBeenCalled();
	});

	it("uses the person's own connection, in the service's tenant", async () => {
		db.gatewayUserConnection.findFirst.mockResolvedValue(connection());
		await expect(userAuthHeaders(RESOURCE, "u1", secret, NOW)).resolves.toEqual({ Authorization: "Bearer gho_access" });
		expect(db.gatewayUserConnection.findFirst).toHaveBeenCalledWith({ where: { resourceId: "res1", userId: "u1", databaseConfigId: "tenant-a" } });
	});

	it("says how to connect when the person has not", async () => {
		db.gatewayUserConnection.findFirst.mockResolvedValue(null);
		await expect(userAuthHeaders(RESOURCE, "u1", secret, NOW)).rejects.toThrow(/has not connected their GitHub account/);
	});

	it("refreshes a lapsed token and keeps a rotated refresh token", async () => {
		db.gatewayUserConnection.findFirst.mockResolvedValue(connection({ expiresAt: new Date(NOW.getTime() + 30_000) }));
		fetchJson.mockResolvedValue({ access_token: "gho_new", refresh_token: "ghr_new", expires_in: 3600 });
		await expect(userAuthHeaders(RESOURCE, "u1", secret, NOW)).resolves.toEqual({ Authorization: "Bearer gho_new" });
		expect(new URLSearchParams(fetchJson.mock.calls[0][1].body).get("refresh_token")).toBe("ghr_refresh");
		const update = db.gatewayUserConnection.update.mock.calls[0][0];
		expect(decryptValue(update.data.accessToken)).toBe("gho_new");
		expect(decryptValue(update.data.refreshToken)).toBe("ghr_new");
	});

	it("asks the person to reconnect when a refresh fails or there is no refresh token", async () => {
		db.gatewayUserConnection.findFirst.mockResolvedValue(connection({ expiresAt: new Date(NOW.getTime() - 1) }));
		fetchJson.mockRejectedValue(new Error("HTTP 400: invalid_grant"));
		await expect(userAuthHeaders(RESOURCE, "u1", secret, NOW)).rejects.toThrow(/expired/);
		db.gatewayUserConnection.findFirst.mockResolvedValue(connection({ expiresAt: new Date(NOW.getTime() - 1), refreshToken: null }));
		await expect(userAuthHeaders(RESOURCE, "u1", secret, NOW)).rejects.toThrow(/expired/);
	});
});

it("disconnects only the person's own connection in the tenant", async () => {
	db.gatewayUserConnection.deleteMany.mockResolvedValue({ count: 1 });
	await expect(disconnectUser("tenant-a", "u1", "res1")).resolves.toBe(true);
	expect(db.gatewayUserConnection.deleteMany).toHaveBeenCalledWith({ where: { databaseConfigId: "tenant-a", userId: "u1", resourceId: "res1" } });
});
