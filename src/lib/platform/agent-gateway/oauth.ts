import { createHash, createHmac, randomBytes, timingSafeEqual } from "crypto";
import prisma from "@/lib/prisma";
import { authenticateAgent, type AuthenticatedAgent } from "./identity";
import { agentById, agentForClientCredentials, agentForClientId } from "./identity-adapter";

// SHIELD: Copilot integration — OAuth 2.0 for the MCP gateway and the
// Shield360 Copilot agent API.
//
// Microsoft Copilot Studio (MCP onboarding wizard, "OAuth 2.0 → Manual") and
// Microsoft 365 Copilot API plugins (OAuthPluginVault) both use the
// authorization code flow; Microsoft 365 turns PKCE on by default. Agents
// that run without a person (a scheduled flow, a script) can use client
// credentials instead.
//
// The OAuth client is a Shield360 agent identity: client_id is the agent's id
// and client_secret its agent token, so every Copilot agent maps to exactly
// one Shield360 agent and acts with that agent's grants, data
// authorizations and approval rules. Rotating or revoking the agent
// revokes every code, access token and refresh token issued to it
// (identity.ts), so new tokens stop at once and existing ones on their next
// use; a rotation never brings back a token issued before it. An access
// token is also refused while its agent is revoked.
//
// Codes, access tokens and refresh tokens are random, opaque and stored only
// as sha256 hashes. Codes and refresh tokens are single use; a refresh
// rotates the refresh token.

export const OAUTH_CODE_PREFIX = "s360c_";
export const OAUTH_ACCESS_PREFIX = "s360o_";
export const OAUTH_REFRESH_PREFIX = "s360r_";

export const CODE_TTL_S = 5 * 60;
export const ACCESS_TTL_S = 60 * 60;
export const REFRESH_TTL_S = 30 * 24 * 60 * 60;
/** How long the consent page's form stays valid. */
export const CONSENT_TTL_S = 10 * 60;

export const OAUTH_SCOPES = ["mcp", "copilot", "offline_access"] as const;

const TOKEN_BYTES = 32;
const PKCE_CHALLENGE = /^[A-Za-z0-9_-]{43,128}$/;
const PKCE_VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;

export class OAuthError extends Error {
	constructor(
		readonly code: "invalid_request" | "invalid_client" | "invalid_grant" | "unauthorized_client" | "unsupported_grant_type" | "invalid_scope" | "access_denied",
		message: string,
		readonly status = 400
	) {
		super(message);
		this.name = "OAuthError";
	}
}

const sha256 = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");
const newSecret = (prefix: string) => `${prefix}${randomBytes(TOKEN_BYTES).toString("base64url")}`;

function serverKey(purpose: string): Buffer {
	const secret = process.env.SHIELD360_VAULT_ENCRYPTION_KEY || process.env.NEXTAUTH_SECRET;
	if (!secret) throw new Error("No server key configured. Set SHIELD360_VAULT_ENCRYPTION_KEY or NEXTAUTH_SECRET.");
	return createHash("sha256").update(`${purpose}\u0000${secret}`, "utf8").digest();
}

/** A keyed hash for one purpose; never reversible without the server key. */
export function keyedHash(purpose: string, value: string): string {
	return createHmac("sha256", serverKey(purpose)).update(value, "utf8").digest("hex");
}

function sameHex(a: string, b: string): boolean {
	const x = Buffer.from(a, "hex");
	const y = Buffer.from(b, "hex");
	return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
}

// ------------------------------------------------------------ redirect URIs

/**
 * Microsoft 365 Copilot plugins always redirect here (Teams Developer Portal
 * OAuth client registration).
 */
export const M365_OAUTH_REDIRECT = "https://teams.microsoft.com/api/platform/v1.0/oAuthRedirect";
/** Copilot Studio / Power Platform connectors: a per-connector callback on the consent service. */
const POWER_PLATFORM_CONSENT_HOST = /^([a-z0-9-]+\.)?consent\.azure-apim\.net$/;

/**
 * Whether `raw` may receive an authorization code: Microsoft's own callback
 * addresses, or one listed exactly in SHIELD360_OAUTH_REDIRECT_URIS.
 */
export function allowedRedirectUri(raw: unknown, env: Record<string, string | undefined> = process.env): string | null {
	if (typeof raw !== "string" || !raw || raw.length > 1000) return null;
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		return null;
	}
	if (url.protocol !== "https:" || url.username || url.password || url.hash) return null;
	const extra = (env.SHIELD360_OAUTH_REDIRECT_URIS || "")
		.split(",")
		.map((v) => v.trim())
		.filter(Boolean);
	if (extra.includes(raw)) return raw;
	if (raw === M365_OAUTH_REDIRECT) return raw;
	if (POWER_PLATFORM_CONSENT_HOST.test(url.hostname.toLowerCase()) && url.pathname.startsWith("/redirect")) return raw;
	return null;
}

// ------------------------------------------------------------------ clients

export type OAuthClient = AuthenticatedAgent;

/**
 * The client a token request authenticates as: HTTP Basic or
 * client_secret_post. The secret is the agent's token; it must belong to the
 * agent named by client_id.
 */
export async function authenticateClient(authorization: string | null, form: URLSearchParams): Promise<OAuthClient> {
	let clientId = form.get("client_id") || "";
	let secret = form.get("client_secret") || "";
	const basic = /^Basic\s+([A-Za-z0-9+/=]+)$/i.exec(authorization || "");
	if (basic) {
		const decoded = Buffer.from(basic[1], "base64").toString("utf8");
		const colon = decoded.indexOf(":");
		if (colon < 0) throw new OAuthError("invalid_client", "Malformed client credentials.", 401);
		try {
			clientId = decodeURIComponent(decoded.slice(0, colon));
			secret = decodeURIComponent(decoded.slice(colon + 1));
		} catch {
			throw new OAuthError("invalid_client", "Malformed client credentials.", 401);
		}
	}
	// Which agent this client is: identity-adapter.ts, the one mapping to change.
	const agent = await agentForClientCredentials(clientId, secret);
	if (!agent) throw new OAuthError("invalid_client", "Client authentication failed.", 401);
	return agent;
}

/** The agent an authorization request names, if it exists and is not revoked. */
export async function clientForAuthorize(clientId: unknown): Promise<{ id: string; name: string; tenantId: string } | null> {
	return agentForClientId(clientId);
}

// ------------------------------------------------------------------- scopes

/** The granted scope: what was asked for, of what Shield360 offers; empty means all. */
export function normaliseScope(raw: unknown): string {
	if (raw === undefined || raw === null || raw === "") return OAUTH_SCOPES.join(" ");
	if (typeof raw !== "string" || raw.length > 500) throw new OAuthError("invalid_scope", "Unknown scope.");
	const asked = Array.from(new Set(raw.split(/\s+/).filter(Boolean)));
	// Identity-provider style scopes (openid, profile, api://…/.default) are ignored rather than refused.
	const known = asked.filter((s) => (OAUTH_SCOPES as readonly string[]).includes(s));
	return (known.length ? known : OAUTH_SCOPES).join(" ");
}

// ---------------------------------------------------------- consent tokens

export type ConsentRequest = {
	userId: string;
	clientId: string;
	redirectUri: string;
	state: string;
	codeChallenge: string;
	scope: string;
};

const consentPayload = (c: ConsentRequest, exp: number) =>
	[c.userId, c.clientId, c.redirectUri, c.state, c.codeChallenge, c.scope, String(exp)].join("\u0000");

/** A signed token tying the consent form to the person shown it and to what they were asked. */
export function signConsent(c: ConsentRequest, now = Date.now()): string {
	const exp = Math.floor(now / 1000) + CONSENT_TTL_S;
	return `${exp}.${keyedHash("agent-oauth-consent", consentPayload(c, exp))}`;
}

export function verifyConsent(token: unknown, c: ConsentRequest, now = Date.now()): boolean {
	if (typeof token !== "string") return false;
	const match = /^(\d{1,12})\.([0-9a-f]{64})$/.exec(token);
	if (!match) return false;
	const exp = Number(match[1]);
	if (exp < Math.floor(now / 1000)) return false;
	return sameHex(match[2], keyedHash("agent-oauth-consent", consentPayload(c, exp)));
}

// -------------------------------------------------------------- the grants

export type TokenResponse = {
	access_token: string;
	token_type: "Bearer";
	expires_in: number;
	scope: string;
	refresh_token?: string;
};

const later = (now: Date, seconds: number) => new Date(now.getTime() + seconds * 1000);

async function store(
	kind: "code" | "access" | "refresh",
	secret: string,
	data: { tenantId: string; agentId: string; userId: string | null; scope: string; ttl: number; redirectUri?: string; codeChallenge?: string },
	now: Date
) {
	await prisma.agentOAuthToken.create({
		data: {
			databaseConfigId: data.tenantId,
			agentId: data.agentId,
			userId: data.userId,
			kind,
			tokenHash: sha256(secret),
			redirectUri: data.redirectUri ?? null,
			codeChallenge: data.codeChallenge ?? null,
			scope: data.scope,
			expiresAt: later(now, data.ttl),
		},
	});
}

async function issueTokens(
	agent: { id: string; tenantId: string },
	userId: string | null,
	scope: string,
	withRefresh: boolean,
	now: Date
): Promise<TokenResponse> {
	const access = newSecret(OAUTH_ACCESS_PREFIX);
	await store("access", access, { tenantId: agent.tenantId, agentId: agent.id, userId, scope, ttl: ACCESS_TTL_S }, now);
	const out: TokenResponse = { access_token: access, token_type: "Bearer", expires_in: ACCESS_TTL_S, scope };
	if (withRefresh) {
		const refresh = newSecret(OAUTH_REFRESH_PREFIX);
		await store("refresh", refresh, { tenantId: agent.tenantId, agentId: agent.id, userId, scope, ttl: REFRESH_TTL_S }, now);
		out.refresh_token = refresh;
	}
	return out;
}

/** Issues an authorization code for a person who consented. */
export async function issueCode(
	agent: { id: string; tenantId: string },
	userId: string,
	input: { redirectUri: string; codeChallenge: string; scope: string },
	now = new Date()
): Promise<string> {
	const code = newSecret(OAUTH_CODE_PREFIX);
	await store(
		"code",
		code,
		{ tenantId: agent.tenantId, agentId: agent.id, userId, scope: input.scope, ttl: CODE_TTL_S, redirectUri: input.redirectUri, codeChallenge: input.codeChallenge || undefined },
		now
	);
	return code;
}

/** Marks a single-use row used; false when another request got there first. */
async function consume(id: string, now: Date): Promise<boolean> {
	const { count } = await prisma.agentOAuthToken.updateMany({ where: { id, usedAt: null, revokedAt: null }, data: { usedAt: now } });
	return count === 1;
}

function pkceMatches(challenge: string, verifier: unknown): boolean {
	if (typeof verifier !== "string" || !PKCE_VERIFIER.test(verifier)) return false;
	const computed = createHash("sha256").update(verifier, "ascii").digest("base64url");
	const a = Buffer.from(computed);
	const b = Buffer.from(challenge);
	return a.length === b.length && timingSafeEqual(a, b);
}

/** The token endpoint: authorization_code, refresh_token or client_credentials. */
export async function exchangeToken(client: OAuthClient, form: URLSearchParams, now = new Date()): Promise<TokenResponse> {
	const grantType = form.get("grant_type");

	if (grantType === "client_credentials") {
		return issueTokens(client, null, normaliseScope(form.get("scope")), false, now);
	}

	if (grantType === "authorization_code") {
		const code = form.get("code") || "";
		if (!code.startsWith(OAUTH_CODE_PREFIX) || code.length > 200) throw new OAuthError("invalid_grant", "Unknown or expired code.");
		const row = await prisma.agentOAuthToken.findUnique({ where: { tokenHash: sha256(code) } });
		if (!row || row.kind !== "code" || row.agentId !== client.id || row.expiresAt <= now || row.usedAt || row.revokedAt) {
			throw new OAuthError("invalid_grant", "Unknown or expired code.");
		}
		// RFC 6749 4.1.3: the redirect_uri must match the one the code was issued for.
		if ((form.get("redirect_uri") || "") !== row.redirectUri) throw new OAuthError("invalid_grant", "redirect_uri does not match.");
		if (row.codeChallenge && !pkceMatches(row.codeChallenge, form.get("code_verifier"))) {
			throw new OAuthError("invalid_grant", "PKCE verification failed.");
		}
		if (!(await consume(row.id, now))) throw new OAuthError("invalid_grant", "Unknown or expired code.");
		return issueTokens(client, row.userId, row.scope, true, now);
	}

	if (grantType === "refresh_token") {
		const refresh = form.get("refresh_token") || "";
		if (!refresh.startsWith(OAUTH_REFRESH_PREFIX) || refresh.length > 200) throw new OAuthError("invalid_grant", "Unknown or expired refresh token.");
		const row = await prisma.agentOAuthToken.findUnique({ where: { tokenHash: sha256(refresh) } });
		if (!row || row.kind !== "refresh" || row.agentId !== client.id || row.expiresAt <= now || row.revokedAt) {
			throw new OAuthError("invalid_grant", "Unknown or expired refresh token.");
		}
		if (row.usedAt) {
			// A refresh token used twice was copied: revoke everything issued to this person for this agent.
			await prisma.agentOAuthToken.updateMany({ where: { agentId: row.agentId, userId: row.userId, revokedAt: null }, data: { revokedAt: now } });
			throw new OAuthError("invalid_grant", "Unknown or expired refresh token.");
		}
		if (!(await consume(row.id, now))) throw new OAuthError("invalid_grant", "Unknown or expired refresh token.");
		return issueTokens(client, row.userId, row.scope, true, now);
	}

	throw new OAuthError("unsupported_grant_type", "Use authorization_code, refresh_token or client_credentials.");
}

// --------------------------------------------------------- access tokens

export type GatewayCaller = AuthenticatedAgent & {
	/** The Shield360 user the agent acts for (authorization code flow), else null. */
	userId: string | null;
	/** How the caller authenticated. */
	via: "agent_token" | "oauth";
	scope: string;
};

/** The agent and person an OAuth access token belongs to, or null. */
export async function authenticateAccessToken(token: string, now = new Date()): Promise<GatewayCaller | null> {
	if (!token.startsWith(OAUTH_ACCESS_PREFIX) || token.length > 200) return null;
	const row = await prisma.agentOAuthToken.findUnique({ where: { tokenHash: sha256(token) } });
	if (!row || row.kind !== "access" || row.revokedAt || row.expiresAt <= now) return null;
	const agent = await agentById(row.agentId);
	if (!agent || agent.tenantId !== row.databaseConfigId) return null;
	if (row.userId && !(await stillMember(row.userId, row.databaseConfigId))) return null;
	return { id: agent.id, name: agent.name, tenantId: agent.tenantId, userId: row.userId, via: "oauth", scope: row.scope };
}

/** Whether a person still belongs to the organisation that owns a tenant (database config). */
export async function stillMember(userId: string, tenantId: string): Promise<boolean> {
	const config = await prisma.databaseConfig.findUnique({ where: { id: tenantId }, select: { project: { select: { organisationId: true } } } });
	const organisationId = config?.project?.organisationId;
	if (!organisationId) return false;
	const membership = await prisma.organisationUser.findUnique({ where: { organisationId_userId: { organisationId, userId } }, select: { userId: true } });
	return !!membership;
}

/** Header names an agent token may be sent in when the client cannot set Authorization (Copilot Studio "API key"). */
export const API_KEY_HEADERS = ["x-api-key", "api-key", "x-shield360-agent-token"] as const;

/**
 * Who is calling the gateway or the Copilot agent API: an agent token as a
 * Bearer credential or in an API-key header, or an OAuth access token.
 */
export async function authenticateGatewayCaller(headers: Pick<Headers, "get">, now = new Date()): Promise<GatewayCaller | null> {
	const bearer = /^Bearer\s+(\S+)$/i.exec(headers.get("authorization") || "")?.[1];
	if (bearer?.startsWith(OAUTH_ACCESS_PREFIX)) return authenticateAccessToken(bearer, now);
	const raw = bearer || API_KEY_HEADERS.map((name) => headers.get(name)?.trim()).find(Boolean);
	if (!raw) return null;
	const token = raw.replace(/^Bearer\s+/i, "");
	const agent = await authenticateAgent(`Bearer ${token}`);
	return agent ? { ...agent, userId: null, via: "agent_token", scope: OAUTH_SCOPES.join(" ") } : null;
}

export const hasScope = (caller: Pick<GatewayCaller, "scope">, scope: (typeof OAUTH_SCOPES)[number]) => caller.scope.split(" ").includes(scope);

export const isPkceChallenge = (value: unknown): value is string => typeof value === "string" && PKCE_CHALLENGE.test(value);
