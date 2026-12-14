/**
 * @jest-environment node
 */
// SHIELD: Copilot integration — OAuth 2.0 for gateway agents.

jest.mock("@/lib/prisma", () => {
	const { fakeModel } = require("../../../fixtures/copilot-db");
	return {
		__esModule: true,
		default: {
			agentIdentity: { findUnique: jest.fn(), update: jest.fn().mockResolvedValue({}) },
			agentOAuthToken: fakeModel(),
			databaseConfig: { findUnique: jest.fn() },
			organisationUser: { findUnique: jest.fn() },
		},
	};
});

import { createHash } from "crypto";
import prisma from "@/lib/prisma";
import { hashAgentToken } from "@/lib/platform/agent-gateway/identity";
import {
	allowedRedirectUri,
	authenticateAccessToken,
	authenticateClient,
	authenticateGatewayCaller,
	exchangeToken,
	issueCode,
	M365_OAUTH_REDIRECT,
	normaliseScope,
	OAuthError,
	signConsent,
	verifyConsent,
} from "@/lib/platform/agent-gateway/oauth";

process.env.NEXTAUTH_SECRET = "test-secret-for-oauth";

const db = prisma as unknown as {
	agentIdentity: { findUnique: jest.Mock };
	agentOAuthToken: { rows: Record<string, unknown>[] };
	databaseConfig: { findUnique: jest.Mock };
	organisationUser: { findUnique: jest.Mock };
};

const TOKEN = "s360a_abcdefghijklmnopqrstuvwxyz0123456789ABCDEF";
const AGENT_ROW = { id: "agent1", name: "Copilot Studio HR", databaseConfigId: "tenant-a", tokenHash: hashAgentToken(TOKEN), revokedAt: null, lastUsedAt: new Date() };
const COPILOT_STUDIO_REDIRECT = "https://global.consent.azure-apim.net/redirect/cr123-5fshield360";

const form = (values: Record<string, string>) => new URLSearchParams(values);
const basic = (id: string, secret: string) => `Basic ${Buffer.from(`${id}:${secret}`).toString("base64")}`;
const pkce = (verifier: string) => createHash("sha256").update(verifier).digest("base64url");

beforeEach(() => {
	db.agentOAuthToken.rows.length = 0;
	db.agentIdentity.findUnique.mockImplementation(async ({ where }: { where: { tokenHash?: string; id?: string } }) =>
		where.tokenHash === AGENT_ROW.tokenHash || where.id === AGENT_ROW.id ? { ...AGENT_ROW } : null
	);
	db.databaseConfig.findUnique.mockResolvedValue({ project: { organisationId: "org-a" } });
	db.organisationUser.findUnique.mockResolvedValue({ userId: "user1" });
});

describe("redirect URIs", () => {
	it("allows Microsoft's callbacks and nothing else", () => {
		expect(allowedRedirectUri(M365_OAUTH_REDIRECT)).toBe(M365_OAUTH_REDIRECT);
		expect(allowedRedirectUri(COPILOT_STUDIO_REDIRECT)).toBe(COPILOT_STUDIO_REDIRECT);
		expect(allowedRedirectUri("https://europe.consent.azure-apim.net/redirect/x")).toBeTruthy();
		expect(allowedRedirectUri("https://evil.example/redirect")).toBeNull();
		expect(allowedRedirectUri("https://consent.azure-apim.net.evil.example/redirect")).toBeNull();
		expect(allowedRedirectUri("http://global.consent.azure-apim.net/redirect/x")).toBeNull();
		expect(allowedRedirectUri("https://user:pw@global.consent.azure-apim.net/redirect/x")).toBeNull();
		expect(allowedRedirectUri("https://teams.microsoft.com/other")).toBeNull();
	});

	it("allows extra exact URIs from the environment", () => {
		const env = { SHIELD360_OAUTH_REDIRECT_URIS: "https://idp.example/cb, https://other.example/cb" };
		expect(allowedRedirectUri("https://idp.example/cb", env)).toBe("https://idp.example/cb");
		expect(allowedRedirectUri("https://idp.example/cb2", env)).toBeNull();
	});
});

describe("client authentication", () => {
	it("accepts the agent's own id and token, by Basic or in the form", async () => {
		await expect(authenticateClient(basic("agent1", TOKEN), form({}))).resolves.toMatchObject({ id: "agent1", tenantId: "tenant-a" });
		await expect(authenticateClient(null, form({ client_id: "agent1", client_secret: TOKEN }))).resolves.toMatchObject({ id: "agent1" });
	});

	it("refuses another agent's id, a wrong secret, or nothing", async () => {
		await expect(authenticateClient(basic("agent2", TOKEN), form({}))).rejects.toMatchObject({ code: "invalid_client", status: 401 });
		await expect(authenticateClient(basic("agent1", "s360a_wrong"), form({}))).rejects.toBeInstanceOf(OAuthError);
		await expect(authenticateClient(null, form({}))).rejects.toBeInstanceOf(OAuthError);
	});

	it("refuses a revoked agent", async () => {
		db.agentIdentity.findUnique.mockResolvedValue({ ...AGENT_ROW, revokedAt: new Date() });
		await expect(authenticateClient(basic("agent1", TOKEN), form({}))).rejects.toBeInstanceOf(OAuthError);
	});
});

describe("grants", () => {
	const client = { id: "agent1", name: "Copilot Studio HR", tenantId: "tenant-a" };

	it("client_credentials issues a short-lived access token with no person and no refresh", async () => {
		const tokens = await exchangeToken(client, form({ grant_type: "client_credentials" }));
		expect(tokens.access_token).toMatch(/^s360o_/);
		expect(tokens.refresh_token).toBeUndefined();
		expect(tokens.expires_in).toBe(3600);
		const caller = await authenticateAccessToken(tokens.access_token);
		expect(caller).toMatchObject({ id: "agent1", tenantId: "tenant-a", userId: null, via: "oauth" });
		// Only hashes are stored.
		expect(JSON.stringify(db.agentOAuthToken.rows)).not.toContain(tokens.access_token);
	});

	it("authorization_code with PKCE issues tokens for the person, once", async () => {
		const verifier = "v".repeat(50);
		const code = await issueCode(client, "user1", { redirectUri: M365_OAUTH_REDIRECT, codeChallenge: pkce(verifier), scope: "copilot" });
		const exchange = form({ grant_type: "authorization_code", code, redirect_uri: M365_OAUTH_REDIRECT, code_verifier: verifier });
		const tokens = await exchangeToken(client, exchange);
		expect(tokens.refresh_token).toMatch(/^s360r_/);
		expect(tokens.scope).toBe("copilot");
		await expect(authenticateAccessToken(tokens.access_token)).resolves.toMatchObject({ userId: "user1", scope: "copilot" });
		// A code is single use.
		await expect(exchangeToken(client, exchange)).rejects.toMatchObject({ code: "invalid_grant" });
	});

	it("refuses a wrong verifier, a different redirect_uri, another client or an expired code", async () => {
		const verifier = "w".repeat(50);
		const code = await issueCode(client, "user1", { redirectUri: M365_OAUTH_REDIRECT, codeChallenge: pkce(verifier), scope: "copilot" });
		await expect(exchangeToken(client, form({ grant_type: "authorization_code", code, redirect_uri: M365_OAUTH_REDIRECT, code_verifier: "x".repeat(50) }))).rejects.toMatchObject({ code: "invalid_grant" });
		await expect(exchangeToken(client, form({ grant_type: "authorization_code", code, redirect_uri: COPILOT_STUDIO_REDIRECT, code_verifier: verifier }))).rejects.toMatchObject({ code: "invalid_grant" });
		await expect(exchangeToken({ ...client, id: "agent2" }, form({ grant_type: "authorization_code", code, redirect_uri: M365_OAUTH_REDIRECT, code_verifier: verifier }))).rejects.toMatchObject({ code: "invalid_grant" });
		const old = await issueCode(client, "user1", { redirectUri: M365_OAUTH_REDIRECT, codeChallenge: "", scope: "mcp" }, new Date(Date.now() - 10 * 60_000));
		await expect(exchangeToken(client, form({ grant_type: "authorization_code", code: old, redirect_uri: M365_OAUTH_REDIRECT }))).rejects.toMatchObject({ code: "invalid_grant" });
	});

	it("rotates refresh tokens and revokes everything when one is replayed", async () => {
		const code = await issueCode(client, "user1", { redirectUri: COPILOT_STUDIO_REDIRECT, codeChallenge: "", scope: "mcp" });
		const first = await exchangeToken(client, form({ grant_type: "authorization_code", code, redirect_uri: COPILOT_STUDIO_REDIRECT }));
		const second = await exchangeToken(client, form({ grant_type: "refresh_token", refresh_token: first.refresh_token! }));
		expect(second.refresh_token).not.toBe(first.refresh_token);
		await expect(exchangeToken(client, form({ grant_type: "refresh_token", refresh_token: first.refresh_token! }))).rejects.toMatchObject({ code: "invalid_grant" });
		// The replay revoked the live tokens too.
		await expect(authenticateAccessToken(second.access_token)).resolves.toBeNull();
	});

	it("refuses unknown grant types", async () => {
		await expect(exchangeToken(client, form({ grant_type: "password" }))).rejects.toMatchObject({ code: "unsupported_grant_type" });
	});
});

describe("access tokens", () => {
	const client = { id: "agent1", name: "x", tenantId: "tenant-a" };

	it("stop working when the agent is revoked or the person leaves the organization", async () => {
		const code = await issueCode(client, "user1", { redirectUri: M365_OAUTH_REDIRECT, codeChallenge: "", scope: "copilot" });
		const { access_token } = await exchangeToken(client, form({ grant_type: "authorization_code", code, redirect_uri: M365_OAUTH_REDIRECT }));
		db.organisationUser.findUnique.mockResolvedValue(null);
		await expect(authenticateAccessToken(access_token)).resolves.toBeNull();
		db.organisationUser.findUnique.mockResolvedValue({ userId: "user1" });
		db.agentIdentity.findUnique.mockResolvedValue({ ...AGENT_ROW, revokedAt: new Date() });
		await expect(authenticateAccessToken(access_token)).resolves.toBeNull();
	});

	it("are refused once expired", async () => {
		const { access_token } = await exchangeToken(client, form({ grant_type: "client_credentials" }), new Date(Date.now() - 2 * 3600_000));
		await expect(authenticateAccessToken(access_token)).resolves.toBeNull();
	});
});

describe("who is calling the gateway", () => {
	const headers = (h: Record<string, string>) => new Headers(h);

	it("accepts an agent token as Bearer or in an API-key header", async () => {
		await expect(authenticateGatewayCaller(headers({ authorization: `Bearer ${TOKEN}` }))).resolves.toMatchObject({ id: "agent1", via: "agent_token" });
		await expect(authenticateGatewayCaller(headers({ "x-api-key": TOKEN }))).resolves.toMatchObject({ id: "agent1" });
		await expect(authenticateGatewayCaller(headers({ "api-key": `Bearer ${TOKEN}` }))).resolves.toMatchObject({ id: "agent1" });
	});

	it("refuses nothing, a bad token, or an unknown OAuth token", async () => {
		await expect(authenticateGatewayCaller(headers({}))).resolves.toBeNull();
		await expect(authenticateGatewayCaller(headers({ "x-api-key": "s360a_nope" }))).resolves.toBeNull();
		await expect(authenticateGatewayCaller(headers({ authorization: "Bearer s360o_unknown" }))).resolves.toBeNull();
	});
});

describe("scopes and consent", () => {
	it("keeps known scopes and defaults to all of them", () => {
		expect(normaliseScope("")).toBe("mcp copilot offline_access");
		expect(normaliseScope("openid copilot")).toBe("copilot");
		expect(normaliseScope("openid profile")).toBe("mcp copilot offline_access");
		expect(() => normaliseScope("x".repeat(600))).toThrow(OAuthError);
	});

	it("binds the consent form to the person and the request", () => {
		const consent = { userId: "user1", clientId: "agent1", redirectUri: M365_OAUTH_REDIRECT, state: "s", codeChallenge: "", scope: "copilot" };
		const token = signConsent(consent);
		expect(verifyConsent(token, consent)).toBe(true);
		expect(verifyConsent(token, { ...consent, userId: "user2" })).toBe(false);
		expect(verifyConsent(token, { ...consent, redirectUri: COPILOT_STUDIO_REDIRECT })).toBe(false);
		expect(verifyConsent(token, consent, Date.now() + 11 * 60_000)).toBe(false);
		expect(verifyConsent("garbage", consent)).toBe(false);
	});
});
