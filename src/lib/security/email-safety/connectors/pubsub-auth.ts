import { createPublicKey, verify, type JsonWebKey } from "crypto";
import { connectorJson, type HttpDeps } from "./http";

// SHIELD: email connectors — Pub/Sub push authentication. The push
// subscription is configured to attach an OIDC token signed by Google for a
// named service account, with Shield360's push URL (or a configured value) as
// the audience. Every push is refused unless that token verifies: RS256,
// a key from Google's published certificates, issuer accounts.google.com,
// the exact audience, the exact service account email (verified), and not
// expired. Nothing in the message is read before that.

export const GOOGLE_CERTS = "https://www.googleapis.com/oauth2/v3/certs";
const ISSUERS = new Set(["https://accounts.google.com", "accounts.google.com"]);
const SKEW_S = 300;
const KEYS_TTL_MS = 6 * 3600 * 1000;
const REFRESH_MIN_MS = 5 * 60 * 1000;

type Key = JsonWebKey & { kid?: string; alg?: string; use?: string };
let cache: { keys: Key[]; at: number } | null = null;

async function keys(deps: HttpDeps, now: number, force = false): Promise<Key[]> {
	if (cache && !force && now - cache.at < KEYS_TTL_MS) return cache.keys;
	if (cache && force && now - cache.at < REFRESH_MIN_MS) return cache.keys;
	const res = await connectorJson<{ keys?: Key[] }>(GOOGLE_CERTS, {}, deps, "Google certificates");
	cache = { keys: Array.isArray(res?.keys) ? res.keys : [], at: now };
	return cache.keys;
}

export class PushAuthError extends Error {}

export type PushAuthConfig = { audience: string; serviceAccountEmail: string };

const part = (s: string) => JSON.parse(Buffer.from(s, "base64url").toString("utf8")) as Record<string, unknown>;

export async function verifyPushToken(authorization: string | null, config: PushAuthConfig, deps: HttpDeps & { now?: number } = {}): Promise<void> {
	if (!config.audience || !config.serviceAccountEmail) throw new PushAuthError("push authentication is not configured");
	const m = /^Bearer ([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(authorization || "");
	if (!m) throw new PushAuthError("missing token");
	const [, h, p, s] = m;
	let header: Record<string, unknown>;
	let claims: Record<string, unknown>;
	try {
		header = part(h);
		claims = part(p);
	} catch {
		throw new PushAuthError("malformed token");
	}
	if (header.alg !== "RS256" || typeof header.kid !== "string") throw new PushAuthError("unexpected algorithm");
	const now = deps.now ?? Date.now();
	let key = (await keys(deps, now)).find((k) => k.kid === header.kid);
	if (!key) key = (await keys(deps, now, true)).find((k) => k.kid === header.kid);
	if (!key) throw new PushAuthError("unknown signing key");
	const { kid: _kid, alg: _alg, use: _use, ...jwk } = key;
	void _kid;
	void _alg;
	void _use;
	let ok = false;
	try {
		ok = verify("RSA-SHA256", Buffer.from(`${h}.${p}`), createPublicKey({ key: jwk as JsonWebKey, format: "jwk" }), Buffer.from(s, "base64url"));
	} catch {
		ok = false;
	}
	if (!ok) throw new PushAuthError("bad signature");
	const sec = Math.floor(now / 1000);
	if (typeof claims.iss !== "string" || !ISSUERS.has(claims.iss)) throw new PushAuthError("wrong issuer");
	const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
	if (!aud.includes(config.audience)) throw new PushAuthError("wrong audience");
	if (claims.email !== config.serviceAccountEmail || claims.email_verified !== true) throw new PushAuthError("wrong service account");
	if (typeof claims.exp !== "number" || claims.exp + SKEW_S < sec) throw new PushAuthError("expired");
	if (typeof claims.iat === "number" && claims.iat - SKEW_S > sec) throw new PushAuthError("issued in the future");
}

/** For tests. */
export function resetPushKeys() {
	cache = null;
}

/** A push body's Gmail notification: the mailbox and its new history id. Null when it is not one. */
export function parsePushBody(body: unknown): { emailAddress: string; historyId: string } | null {
	if (!body || typeof body !== "object") return null;
	const message = (body as { message?: unknown }).message;
	if (!message || typeof message !== "object") return null;
	const data = (message as { data?: unknown }).data;
	if (typeof data !== "string" || data.length > 4096) return null;
	try {
		const decoded = JSON.parse(Buffer.from(data, "base64").toString("utf8")) as { emailAddress?: unknown; historyId?: unknown };
		const emailAddress = typeof decoded.emailAddress === "string" ? decoded.emailAddress.trim().toLowerCase() : "";
		const historyId = typeof decoded.historyId === "number" || typeof decoded.historyId === "string" ? String(decoded.historyId) : "";
		if (!/^[^\s@]{1,64}@[^\s@]{1,255}$/.test(emailAddress) || !/^\d{1,20}$/.test(historyId)) return null;
		return { emailAddress, historyId };
	} catch {
		return null;
	}
}
