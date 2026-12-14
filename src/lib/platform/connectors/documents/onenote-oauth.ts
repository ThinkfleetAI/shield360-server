import { createHash, randomBytes } from "crypto";
import prisma from "@/lib/prisma";
import { gatewayJson } from "@/lib/platform/agent-gateway/http";
import { ONENOTE_SCOPES } from "@/lib/platform/agent-gateway/documents/onenote";
import { decryptValue, encryptValue } from "@/utils/crypto";
import { documentSource, metadataOf, storeSecret } from "./source";

// The one-time delegated sign-in a OneNote connector needs (Microsoft retired
// app-only OneNote access). Authorization code with PKCE; the state, verifier,
// admin and tenant ride in an encrypted, short-lived, http-only cookie, so the
// callback only completes the sign-in the same admin started, for a connector
// of the same tenant. Only the refresh token is kept, encrypted.

export const ONENOTE_OAUTH_COOKIE = "s360_onenote_oauth";
const MAX_AGE_S = 600;

type Pending = { connectorId: string; tenantId: string; userId: string; state: string; verifier: string; redirectUri: string; exp: number };

export class OneNoteSignInError extends Error {}

/** The address the browser reached, which is what Microsoft redirects back to. */
export function serverOrigin(request: Request): string {
	const forwardedHost = request.headers.get("x-forwarded-host") || request.headers.get("host");
	const proto = request.headers.get("x-forwarded-proto");
	if (forwardedHost) {
		const scheme = proto || (forwardedHost.startsWith("localhost") || forwardedHost.startsWith("127.") ? "http" : "https");
		return `${scheme}://${forwardedHost}`;
	}
	return new URL(request.url).origin;
}

const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const authorityOf = (settings: Record<string, unknown>) => (text(settings.authorityBase) || "https://login.microsoftonline.com").replace(/\/+$/, "");
const networkOf = (s: Record<string, unknown>) => ({ allowHttp: s.allowHttp === true, allowPrivateNetwork: s.allowPrivateNetwork === true });

async function oneNoteSource(tenantId: string, connectorId: string) {
	const source = await documentSource(tenantId, connectorId);
	if (!source || source.kind !== "onenote") throw new OneNoteSignInError("OneNote connector not found.");
	return source;
}

/** Where to send the admin, and the cookie that must come back with them. */
export async function startOneNoteSignIn(request: Request, tenantId: string, userId: string, connectorId: string) {
	const source = await oneNoteSource(tenantId, connectorId);
	const { tenantId: directory, clientId } = await source.credentials();
	if (!directory || !clientId) throw new OneNoteSignInError("Set the tenant id and client id on the connector first.");
	const state = randomBytes(24).toString("base64url");
	const verifier = randomBytes(48).toString("base64url");
	const redirectUri = `${serverOrigin(request)}/api/documents/oauth/callback`;
	const pending: Pending = { connectorId, tenantId, userId, state, verifier, redirectUri, exp: Date.now() + MAX_AGE_S * 1000 };
	const params = new URLSearchParams({
		client_id: clientId,
		response_type: "code",
		redirect_uri: redirectUri,
		response_mode: "query",
		scope: ONENOTE_SCOPES,
		state,
		code_challenge: createHash("sha256").update(verifier).digest("base64url"),
		code_challenge_method: "S256",
		prompt: "select_account",
	});
	return {
		location: `${authorityOf(source.settings)}/${encodeURIComponent(directory)}/oauth2/v2.0/authorize?${params}`,
		cookie: `${ONENOTE_OAUTH_COOKIE}=${encodeURIComponent(encryptValue(JSON.stringify(pending)))}; Path=/api/documents/oauth; HttpOnly; SameSite=Lax; Max-Age=${MAX_AGE_S}${
			redirectUri.startsWith("https:") ? "; Secure" : ""
		}`,
	};
}

export const clearOneNoteCookie = `${ONENOTE_OAUTH_COOKIE}=; Path=/api/documents/oauth; HttpOnly; SameSite=Lax; Max-Age=0`;

function readPending(cookieHeader: string | null): Pending | null {
	const raw = (cookieHeader || "")
		.split(/;\s*/)
		.find((c) => c.startsWith(`${ONENOTE_OAUTH_COOKIE}=`))
		?.slice(ONENOTE_OAUTH_COOKIE.length + 1);
	if (!raw) return null;
	try {
		return JSON.parse(decryptValue(decodeURIComponent(raw), { logErrors: false })) as Pending;
	} catch {
		return null;
	}
}

/**
 * Completes the sign-in: checks it is the one this admin started, trades the
 * code for tokens, and keeps the refresh token. Returns the account's name.
 */
export async function finishOneNoteSignIn(request: Request, userId: string, tenantId: string): Promise<string> {
	const url = new URL(request.url);
	const pending = readPending(request.headers.get("cookie"));
	if (!pending || pending.exp < Date.now()) throw new OneNoteSignInError("The sign-in took too long or was not started here. Try again.");
	if (pending.userId !== userId || pending.tenantId !== tenantId) throw new OneNoteSignInError("This sign-in was started by someone else.");
	if (!url.searchParams.get("state") || url.searchParams.get("state") !== pending.state) throw new OneNoteSignInError("The sign-in could not be verified.");
	const failure = url.searchParams.get("error_description") || url.searchParams.get("error");
	if (failure) throw new OneNoteSignInError(`Microsoft declined the sign-in: ${failure.slice(0, 300)}`);
	const code = url.searchParams.get("code");
	if (!code) throw new OneNoteSignInError("Microsoft returned no authorization code.");

	const source = await oneNoteSource(tenantId, pending.connectorId);
	const credentials = await source.credentials();
	const policy = networkOf(source.settings);
	const tokens = await gatewayJson<{ access_token?: string; refresh_token?: string }>(
		`${authorityOf(source.settings)}/${encodeURIComponent(credentials.tenantId || "")}/oauth2/v2.0/token`,
		{
			method: "POST",
			headers: { "Content-Type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({
				grant_type: "authorization_code",
				client_id: credentials.clientId || "",
				client_secret: credentials.clientSecret || "",
				code,
				redirect_uri: pending.redirectUri,
				code_verifier: pending.verifier,
				scope: ONENOTE_SCOPES,
			}).toString(),
		},
		policy
	).catch((error) => {
		throw new OneNoteSignInError(`Microsoft would not complete the sign-in: ${(error as Error).message}`);
	});
	if (!tokens.refresh_token || !tokens.access_token) {
		throw new OneNoteSignInError("Microsoft returned no refresh token; check the app has the offline_access permission.");
	}
	const graph = (text(source.settings.graphBase) || "https://graph.microsoft.com/v1.0").replace(/\/+$/, "");
	const me = await gatewayJson<{ userPrincipalName?: string; mail?: string; displayName?: string }>(
		`${graph}/me?$select=userPrincipalName,mail,displayName`,
		{ headers: { Authorization: `Bearer ${tokens.access_token}` } },
		policy
	).catch(() => ({}) as { userPrincipalName?: string; mail?: string; displayName?: string });
	const account = me.userPrincipalName || me.mail || me.displayName || "a Microsoft account";

	await storeSecret(pending.connectorId, "refreshToken", tokens.refresh_token);
	const row = await prisma.connectorInstance.findUnique({ where: { id: pending.connectorId }, select: { metadata: true } });
	await prisma.connectorInstance.update({
		where: { id: pending.connectorId },
		data: { metadata: JSON.stringify({ ...metadataOf(row || {}), signedInAs: account, signedInAt: new Date().toISOString() }) },
	});
	return account;
}
