import { createHash, randomBytes } from "crypto";
import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { decryptValue, encryptValue } from "@/utils/crypto";
import { gatewayJson } from "./http";
import { AgentGatewayError } from "./identity";

// SHIELD: per-person OAuth to upstream services.
//
// A tool resource whose auth is "user_oauth" is called as each person, with
// that person's own account: an agent working for Ana reaches GitHub as Ana,
// so it can see only what Ana can see. Each person connects their account
// once (authorization code with PKCE); the tokens are kept encrypted per
// person and service, refreshed when they lapse, and never shown again.
//
// The gateway uses a person's token only for a caller that proved who it acts
// for — an OAuth access token issued to the agent with a signed-in Shield360
// user (CallContext.verifiedUserId). The X-Shield360-On-Behalf-Of header is
// only asserted by whoever holds the agent's token, so it never unlocks a
// person's account, and there is no fallback to a shared credential.

export const USER_OAUTH_COOKIE = "s360_gateway_oauth";
export const USER_OAUTH_COOKIE_PATH = "/api/agent-access/oauth";
const MAX_AGE_S = 600;
/** Refresh a little before the provider's expiry, so a call never carries a token about to lapse. */
const REFRESH_EARLY_MS = 60_000;

export type UserOAuthSettings = { authorizeUrl: string; tokenUrl: string; clientId: string; scopes: string };

type ResourceLike = { id: string; databaseConfigId: string; name: string; settings: unknown };

type Pending = { resourceId: string; tenantId: string; userId: string; state: string; verifier: string; redirectUri: string; exp: number };

type TokenAnswer = { access_token?: string; refresh_token?: string; expires_in?: number | string; scope?: string; token_type?: string };

/** Why a call cannot use a person's account; the message says what to do. */
export class UserConnectionRequired extends Error {}
export class UserSignInError extends Error {}

const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : "");

export function userOAuthSettings(settings: unknown): UserOAuthSettings | null {
	const s = (settings as Record<string, unknown>) || {};
	const out = { authorizeUrl: text(s.oauthAuthorizeUrl), tokenUrl: text(s.oauthTokenUrl), clientId: text(s.oauthClientId), scopes: text(s.oauthScopes) };
	return out.authorizeUrl && out.tokenUrl && out.clientId ? out : null;
}

const networkOf = (settings: unknown) => {
	const s = (settings as Record<string, unknown>) || {};
	return { allowHttp: s.allowHttp === true, allowPrivateNetwork: s.allowPrivateNetwork === true };
};

/** The address the browser reached, which is what the provider redirects back to. */
export function serverOrigin(request: Request): string {
	const forwardedHost = request.headers.get("x-forwarded-host") || request.headers.get("host");
	const proto = request.headers.get("x-forwarded-proto");
	if (forwardedHost) {
		const scheme = proto || (forwardedHost.startsWith("localhost") || forwardedHost.startsWith("127.") ? "http" : "https");
		return `${scheme}://${forwardedHost}`;
	}
	return new URL(request.url).origin;
}

async function userOAuthResource(tenantId: string, resourceId: string) {
	const row = await prisma.toolResource.findFirst({ where: { id: resourceId, databaseConfigId: tenantId } });
	const settings = row ? userOAuthSettings(row.settings) : null;
	if (!row || !settings) throw new UserSignInError(getMessage().GATEWAY_USER_OAUTH_NOT_CONFIGURED);
	return { row, settings };
}

/** Where to send the person, and the cookie that must come back with them. */
export async function startUserSignIn(request: Request, tenantId: string, userId: string, resourceId: string) {
	const { settings } = await userOAuthResource(tenantId, resourceId);
	const state = randomBytes(24).toString("base64url");
	const verifier = randomBytes(48).toString("base64url");
	const redirectUri = `${serverOrigin(request)}${USER_OAUTH_COOKIE_PATH}/callback`;
	const pending: Pending = { resourceId, tenantId, userId, state, verifier, redirectUri, exp: Date.now() + MAX_AGE_S * 1000 };
	const url = new URL(settings.authorizeUrl);
	url.searchParams.set("client_id", settings.clientId);
	url.searchParams.set("response_type", "code");
	url.searchParams.set("redirect_uri", redirectUri);
	if (settings.scopes) url.searchParams.set("scope", settings.scopes);
	url.searchParams.set("state", state);
	url.searchParams.set("code_challenge", createHash("sha256").update(verifier).digest("base64url"));
	url.searchParams.set("code_challenge_method", "S256");
	return {
		location: url.toString(),
		cookie: `${USER_OAUTH_COOKIE}=${encodeURIComponent(encryptValue(JSON.stringify(pending)))}; Path=${USER_OAUTH_COOKIE_PATH}; HttpOnly; SameSite=Lax; Max-Age=${MAX_AGE_S}${
			redirectUri.startsWith("https:") ? "; Secure" : ""
		}`,
	};
}

export const clearUserOAuthCookie = `${USER_OAUTH_COOKIE}=; Path=${USER_OAUTH_COOKIE_PATH}; HttpOnly; SameSite=Lax; Max-Age=0`;

function readPending(cookieHeader: string | null): Pending | null {
	const raw = (cookieHeader || "")
		.split(/;\s*/)
		.find((c) => c.startsWith(`${USER_OAUTH_COOKIE}=`))
		?.slice(USER_OAUTH_COOKIE.length + 1);
	if (!raw) return null;
	try {
		return JSON.parse(decryptValue(decodeURIComponent(raw), { logErrors: false })) as Pending;
	} catch {
		return null;
	}
}

async function tokenRequest(resource: ResourceLike, settings: UserOAuthSettings, clientSecret: string, body: Record<string, string>): Promise<TokenAnswer> {
	return gatewayJson<TokenAnswer>(
		settings.tokenUrl,
		{
			method: "POST",
			headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
			body: new URLSearchParams({ client_id: settings.clientId, ...(clientSecret ? { client_secret: clientSecret } : {}), ...body }).toString(),
		},
		networkOf(resource.settings)
	);
}

function expiryOf(answer: TokenAnswer): Date | null {
	const seconds = Number(answer.expires_in);
	return Number.isFinite(seconds) && seconds > 0 ? new Date(Date.now() + seconds * 1000) : null;
}

/**
 * Completes the sign-in: checks it is the one this person started, for a
 * service of this tenant, trades the code for tokens and keeps them for this
 * person. Returns the resource id, so the caller can read the tools.
 */
export async function finishUserSignIn(
	request: Request,
	userId: string,
	tenantId: string,
	clientSecretFor: (row: ResourceLike) => Promise<string>
): Promise<{ resourceId: string; name: string }> {
	const m = getMessage();
	const url = new URL(request.url);
	const pending = readPending(request.headers.get("cookie"));
	if (!pending || pending.exp < Date.now()) throw new UserSignInError(m.GATEWAY_USER_OAUTH_EXPIRED);
	if (pending.userId !== userId || pending.tenantId !== tenantId) throw new UserSignInError(m.GATEWAY_USER_OAUTH_OTHER_PERSON);
	if (!url.searchParams.get("state") || url.searchParams.get("state") !== pending.state) throw new UserSignInError(m.GATEWAY_USER_OAUTH_UNVERIFIED);
	const failure = url.searchParams.get("error_description") || url.searchParams.get("error");
	if (failure) throw new UserSignInError(m.GATEWAY_USER_OAUTH_DECLINED(failure.slice(0, 300)));
	const code = url.searchParams.get("code");
	if (!code) throw new UserSignInError(m.GATEWAY_USER_OAUTH_NO_CODE);

	const { row, settings } = await userOAuthResource(tenantId, pending.resourceId);
	const answer = await tokenRequest(row, settings, await clientSecretFor(row), {
		grant_type: "authorization_code",
		code,
		redirect_uri: pending.redirectUri,
		code_verifier: pending.verifier,
	}).catch((error) => {
		throw new UserSignInError(m.GATEWAY_USER_OAUTH_EXCHANGE_FAILED(String((error as Error).message || error).slice(0, 300)));
	});
	if (!answer.access_token) throw new UserSignInError(m.GATEWAY_USER_OAUTH_NO_TOKEN);

	const data = {
		accessToken: encryptValue(answer.access_token),
		refreshToken: answer.refresh_token ? encryptValue(answer.refresh_token) : null,
		expiresAt: expiryOf(answer),
		scope: text(answer.scope).slice(0, 1000) || settings.scopes.slice(0, 1000),
	};
	await prisma.gatewayUserConnection.upsert({
		where: { resourceId_userId: { resourceId: row.id, userId } },
		create: { databaseConfigId: tenantId, resourceId: row.id, userId, ...data },
		update: data,
	});
	return { resourceId: row.id, name: row.name };
}

/**
 * The Authorization header for calling a "user_oauth" resource as this
 * person, refreshing the token when it has lapsed. Throws
 * UserConnectionRequired, with what to do, when there is no person or no
 * connection.
 */
export async function userAuthHeaders(
	resource: ResourceLike,
	userId: string | null | undefined,
	clientSecretFor: (row: ResourceLike) => Promise<string>,
	now: Date = new Date()
): Promise<Record<string, string>> {
	const m = getMessage();
	if (!userId) throw new UserConnectionRequired(m.GATEWAY_USER_OAUTH_NEEDS_PERSON(resource.name));
	const connection = await prisma.gatewayUserConnection.findFirst({
		where: { resourceId: resource.id, userId, databaseConfigId: resource.databaseConfigId },
	});
	if (!connection) throw new UserConnectionRequired(m.GATEWAY_USER_OAUTH_NOT_CONNECTED(resource.name));
	let accessToken: string;
	try {
		accessToken = decryptValue(connection.accessToken, { logErrors: false });
	} catch {
		throw new UserConnectionRequired(m.GATEWAY_USER_OAUTH_RECONNECT(resource.name));
	}
	const lapsed = connection.expiresAt && connection.expiresAt.getTime() - REFRESH_EARLY_MS <= now.getTime();
	if (lapsed) {
		const settings = userOAuthSettings(resource.settings);
		if (!connection.refreshToken || !settings) throw new UserConnectionRequired(m.GATEWAY_USER_OAUTH_RECONNECT(resource.name));
		let answer: TokenAnswer;
		try {
			answer = await tokenRequest(resource, settings, await clientSecretFor(resource), {
				grant_type: "refresh_token",
				refresh_token: decryptValue(connection.refreshToken, { logErrors: false }),
			});
		} catch {
			throw new UserConnectionRequired(m.GATEWAY_USER_OAUTH_RECONNECT(resource.name));
		}
		if (!answer.access_token) throw new UserConnectionRequired(m.GATEWAY_USER_OAUTH_RECONNECT(resource.name));
		accessToken = answer.access_token;
		await prisma.gatewayUserConnection.update({
			where: { id: connection.id },
			data: {
				accessToken: encryptValue(answer.access_token),
				// A provider that rotates refresh tokens sends a new one; one that does not keeps the old.
				...(answer.refresh_token ? { refreshToken: encryptValue(answer.refresh_token) } : {}),
				expiresAt: expiryOf(answer),
			},
		});
	}
	return { Authorization: `Bearer ${accessToken}` };
}

/** Which of these services this person has connected, and since when. Never a token. */
export async function connectionsOf(tenantId: string, userId: string): Promise<Map<string, { connectedAt: Date }>> {
	const rows = await prisma.gatewayUserConnection.findMany({
		where: { databaseConfigId: tenantId, userId },
		select: { resourceId: true, createdAt: true },
	});
	return new Map(rows.map((r) => [r.resourceId, { connectedAt: r.createdAt }]));
}

/** Removes this person's own connection to a service. */
export async function disconnectUser(tenantId: string, userId: string, resourceId: string): Promise<boolean> {
	const { count } = await prisma.gatewayUserConnection.deleteMany({ where: { databaseConfigId: tenantId, userId, resourceId } });
	return count > 0;
}

/** Checks the settings an administrator gave for per-person OAuth. */
export function assertUserOAuthSettings(settings: Record<string, unknown>) {
	if (!userOAuthSettings(settings)) throw new AgentGatewayError(getMessage().GATEWAY_USER_OAUTH_SETTINGS_REQUIRED);
}
