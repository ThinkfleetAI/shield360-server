import { constants, createHash, createPublicKey, randomBytes, verify, type JsonWebKey } from "crypto";
import prisma from "@/lib/prisma";
import { safeFetch, type LookupFn } from "@/lib/platform/connectors/datasource/http/safe-fetch";
import { decryptValue, encryptValue } from "@/utils/crypto";
import { purgeExpiredSso, sameHash, sha256, SSO_REQUEST_TTL_MS } from "@/lib/portal/sso/flow";
import { portalSsoUrls } from "@/lib/portal/sso/urls";
import type { SsoConfigRow } from "@/lib/portal/sso/config";

// SHIELD: customer portal SSO — OpenID Connect (authorization code flow with
// PKCE) for one portal customer.
//
// - Discovery, token and JWKS requests go through safeFetch: https only, no
//   private or metadata addresses, every redirect re-checked, bounded size.
// - The discovery document's issuer must be the configured issuer exactly.
// - state, nonce and the PKCE verifier are random per sign-in. Only the
//   state's SHA-256 is stored, with the nonce, the verifier (encrypted), the
//   customer and the browser binding; the callback consumes the row once
//   (deleting it is the redemption) and refuses it for another customer,
//   another browser, or after ten minutes.
// - The ID token is verified here with node's crypto against the provider's
//   JWKS: RS256/384/512, PS256/384/512 or ES256/384 only (never "none" or a
//   shared-secret HMAC), iss = issuer, aud contains the client ID (azp must
//   be it when present or when there are several audiences), exp in the
//   future and iat not in it (a minute's skew), nonce = the stored nonce.
// - email_verified: false is refused. Whether the address may sign in at all
//   (verified domain of this customer) is admission.ts's decision.
// - The client secret is decrypted only to call the token endpoint, and is
//   redacted from any error message safeFetch builds.

const CLOCK_SKEW_S = 60;
const CACHE_MS = 10 * 60 * 1000;

export class OidcError extends Error {
	constructor(readonly reason: "not_configured" | "discovery" | "state" | "token" | "id_token" | "no_email") {
		super(reason);
		this.name = "OidcError";
	}
}

export type OidcDeps = { fetchImpl?: typeof fetch; lookup?: LookupFn; now?: () => number };

export type PortalOidcContext = {
	customerId: string;
	issuer: string;
	clientId: string;
	/** Encrypted (enc:v1) as stored. */
	clientSecret: string;
	scopes: string;
};

export function portalOidcContext(row: SsoConfigRow): PortalOidcContext | null {
	if (row.protocol !== "oidc" || !row.oidcIssuer || !row.oidcClientId || !row.oidcClientSecret) return null;
	return { customerId: row.customerId, issuer: row.oidcIssuer, clientId: row.oidcClientId, clientSecret: row.oidcClientSecret, scopes: row.oidcScopes };
}

type Provider = { issuer: string; authorization_endpoint: string; token_endpoint: string; jwks_uri: string };
type Jwk = JsonWebKey & { kid?: string; kty?: string; use?: string; alg?: string };

const discoveryCache = new Map<string, { provider: Provider; at: number }>();
const jwksCache = new Map<string, { keys: Jwk[]; at: number }>();

/** For tests: forget discovered providers and keys. */
export function resetOidcCaches() {
	discoveryCache.clear();
	jwksCache.clear();
}

const isHttps = (value: unknown): value is string => {
	if (typeof value !== "string") return false;
	try {
		return new URL(value).protocol === "https:";
	} catch {
		return false;
	}
};

const fetchOptions = (deps: OidcDeps) => ({ fetchImpl: deps.fetchImpl, lookup: deps.lookup, timeoutMs: 10_000, maxResponseBytes: 256 * 1024, headers: { Accept: "application/json" } });

async function discover(issuer: string, deps: OidcDeps): Promise<Provider> {
	const now = (deps.now ?? Date.now)();
	const cached = discoveryCache.get(issuer);
	if (cached && now - cached.at < CACHE_MS) return cached.provider;
	let doc: Record<string, unknown>;
	try {
		doc = await safeFetch<Record<string, unknown>>(`${issuer.replace(/\/$/, "")}/.well-known/openid-configuration`, fetchOptions(deps));
	} catch {
		throw new OidcError("discovery");
	}
	if (!doc || typeof doc !== "object") throw new OidcError("discovery");
	if (doc.issuer !== issuer) throw new OidcError("discovery");
	if (!isHttps(doc.authorization_endpoint) || !isHttps(doc.token_endpoint) || !isHttps(doc.jwks_uri)) throw new OidcError("discovery");
	const provider: Provider = { issuer, authorization_endpoint: doc.authorization_endpoint, token_endpoint: doc.token_endpoint, jwks_uri: doc.jwks_uri };
	discoveryCache.set(issuer, { provider, at: now });
	return provider;
}

async function jwks(uri: string, deps: OidcDeps, refresh = false): Promise<Jwk[]> {
	const now = (deps.now ?? Date.now)();
	const cached = jwksCache.get(uri);
	if (!refresh && cached && now - cached.at < CACHE_MS) return cached.keys;
	let body: { keys?: unknown };
	try {
		body = await safeFetch<{ keys?: unknown }>(uri, fetchOptions(deps));
	} catch {
		throw new OidcError("id_token");
	}
	const keys = Array.isArray(body?.keys) ? (body.keys as Jwk[]).filter((k) => k && typeof k === "object") : [];
	jwksCache.set(uri, { keys, at: now });
	return keys;
}

const pkceChallenge = (verifier: string) => createHash("sha256").update(verifier).digest("base64url");

/**
 * Starts a sign-in: records state (hashed), nonce, PKCE verifier (encrypted),
 * the browser binding and the landing page, and answers the provider URL.
 */
export async function portalOidcAuthorizeUrl(ctx: PortalOidcContext, bindingHash: string, returnTo: string, deps: OidcDeps = {}, loginHint?: string | null): Promise<string> {
	const urls = portalSsoUrls(ctx.customerId);
	if (!urls) throw new OidcError("not_configured");
	await purgeExpiredSso();
	const provider = await discover(ctx.issuer, deps);
	const state = randomBytes(32).toString("base64url");
	const nonce = randomBytes(32).toString("base64url");
	const verifier = randomBytes(48).toString("base64url");
	await prisma.portalSsoRequest.create({
		data: {
			id: sha256(state),
			customerId: ctx.customerId,
			protocol: "oidc",
			bindingHash,
			nonce,
			codeVerifier: encryptValue(verifier),
			returnTo,
			expiresAt: new Date((deps.now ?? Date.now)() + SSO_REQUEST_TTL_MS),
		},
	});
	const url = new URL(provider.authorization_endpoint);
	url.searchParams.set("response_type", "code");
	url.searchParams.set("client_id", ctx.clientId);
	url.searchParams.set("redirect_uri", urls.oidcCallbackUrl);
	url.searchParams.set("scope", ctx.scopes);
	url.searchParams.set("state", state);
	url.searchParams.set("nonce", nonce);
	url.searchParams.set("code_challenge", pkceChallenge(verifier));
	url.searchParams.set("code_challenge_method", "S256");
	if (loginHint) url.searchParams.set("login_hint", loginHint);
	return url.toString();
}

const b64json = (part: string): Record<string, unknown> | null => {
	try {
		const value = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
		return value && typeof value === "object" && !Array.isArray(value) ? value : null;
	} catch {
		return null;
	}
};

const ALGORITHMS: Record<string, { hash: string; kty: string; pss?: boolean; ec?: boolean }> = {
	RS256: { hash: "sha256", kty: "RSA" },
	RS384: { hash: "sha384", kty: "RSA" },
	RS512: { hash: "sha512", kty: "RSA" },
	PS256: { hash: "sha256", kty: "RSA", pss: true },
	PS384: { hash: "sha384", kty: "RSA", pss: true },
	PS512: { hash: "sha512", kty: "RSA", pss: true },
	ES256: { hash: "sha256", kty: "EC", ec: true },
	ES384: { hash: "sha384", kty: "EC", ec: true },
};

/** Verifies an ID token's signature and claims; answers its claims. */
export async function verifyIdToken(
	token: string,
	expected: { issuer: string; clientId: string; nonce: string; jwksUri: string },
	deps: OidcDeps = {}
): Promise<Record<string, unknown>> {
	const parts = typeof token === "string" ? token.split(".") : [];
	if (parts.length !== 3) throw new OidcError("id_token");
	const header = b64json(parts[0]);
	const claims = b64json(parts[1]);
	if (!header || !claims) throw new OidcError("id_token");
	const alg = typeof header.alg === "string" ? header.alg : "";
	const spec = ALGORITHMS[alg];
	if (!spec) throw new OidcError("id_token");
	const kid = typeof header.kid === "string" ? header.kid : null;

	const pick = (keys: Jwk[]) => {
		const usable = keys.filter((k) => k.kty === spec.kty && (!k.use || k.use === "sig") && (!k.alg || k.alg === alg));
		return kid ? usable.find((k) => k.kid === kid) : usable.length === 1 ? usable[0] : undefined;
	};
	let jwk = pick(await jwks(expected.jwksUri, deps));
	if (!jwk && kid) jwk = pick(await jwks(expected.jwksUri, deps, true));
	if (!jwk) throw new OidcError("id_token");

	let ok = false;
	try {
		const key = createPublicKey({ key: jwk as JsonWebKey, format: "jwk" });
		const data = Buffer.from(`${parts[0]}.${parts[1]}`);
		const signature = Buffer.from(parts[2], "base64url");
		ok = verify(
			spec.hash,
			data,
			spec.pss
				? { key, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: constants.RSA_PSS_SALTLEN_DIGEST }
				: spec.ec
					? { key, dsaEncoding: "ieee-p1363" }
					: key,
			signature
		);
	} catch {
		ok = false;
	}
	if (!ok) throw new OidcError("id_token");

	const now = Math.floor((deps.now ?? Date.now)() / 1000);
	if (claims.iss !== expected.issuer) throw new OidcError("id_token");
	const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
	if (!aud.includes(expected.clientId)) throw new OidcError("id_token");
	if ((aud.length > 1 || claims.azp !== undefined) && claims.azp !== expected.clientId) throw new OidcError("id_token");
	if (typeof claims.exp !== "number" || claims.exp + CLOCK_SKEW_S <= now) throw new OidcError("id_token");
	if (claims.iat !== undefined && (typeof claims.iat !== "number" || claims.iat - CLOCK_SKEW_S > now)) throw new OidcError("id_token");
	if (claims.nbf !== undefined && (typeof claims.nbf !== "number" || claims.nbf - CLOCK_SKEW_S > now)) throw new OidcError("id_token");
	if (typeof claims.nonce !== "string" || !sameHash(sha256(claims.nonce), sha256(expected.nonce))) throw new OidcError("id_token");
	return claims;
}

export type OidcIdentity = { email: string; name: string | null; returnTo: string | null };

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,253}$/;

/**
 * Finishes a sign-in: consumes the state for this customer and browser, swaps
 * the code (with the PKCE verifier) for tokens, verifies the ID token and
 * answers who it names. Throws OidcError on every refusal.
 */
export async function completePortalOidc(
	ctx: PortalOidcContext,
	params: { state: unknown; code: unknown },
	bindingHash: string | null,
	deps: OidcDeps = {}
): Promise<OidcIdentity> {
	const urls = portalSsoUrls(ctx.customerId);
	if (!urls) throw new OidcError("not_configured");
	if (typeof params.state !== "string" || params.state.length < 16 || params.state.length > 256) throw new OidcError("state");
	if (typeof params.code !== "string" || !params.code || params.code.length > 4096) throw new OidcError("state");
	if (!bindingHash) throw new OidcError("state");
	const id = sha256(params.state);
	const row = await prisma.portalSsoRequest.findFirst({ where: { id, customerId: ctx.customerId, protocol: "oidc" } });
	if (!row || !sameHash(row.bindingHash, bindingHash)) throw new OidcError("state");
	// Deleting it is the redemption: a second callback with the same state finds nothing.
	const consumed = await prisma.portalSsoRequest.deleteMany({ where: { id, customerId: ctx.customerId, protocol: "oidc" } });
	if (consumed.count !== 1) throw new OidcError("state");
	if (row.expiresAt.getTime() <= (deps.now ?? Date.now)() || !row.nonce || !row.codeVerifier) throw new OidcError("state");

	const provider = await discover(ctx.issuer, deps);
	const secret = decryptValue(ctx.clientSecret);
	const verifier = decryptValue(row.codeVerifier);
	const basic = Buffer.from(`${encodeURIComponent(ctx.clientId)}:${encodeURIComponent(secret)}`).toString("base64");
	let tokens: Record<string, unknown>;
	try {
		tokens = await safeFetch<Record<string, unknown>>(provider.token_endpoint, {
			...fetchOptions(deps),
			method: "POST",
			headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded", Authorization: `Basic ${basic}` },
			body: new URLSearchParams({ grant_type: "authorization_code", code: params.code, redirect_uri: urls.oidcCallbackUrl, code_verifier: verifier }).toString(),
			redactValues: [secret, basic, params.code, verifier],
		});
	} catch {
		throw new OidcError("token");
	}
	const idToken = tokens && typeof tokens === "object" ? tokens.id_token : undefined;
	if (typeof idToken !== "string") throw new OidcError("token");
	const claims = await verifyIdToken(idToken, { issuer: provider.issuer, clientId: ctx.clientId, nonce: row.nonce, jwksUri: provider.jwks_uri }, deps);

	if (claims.email_verified === false || claims.email_verified === "false") throw new OidcError("no_email");
	const email = typeof claims.email === "string" ? claims.email.trim().toLowerCase() : "";
	if (!EMAIL.test(email)) throw new OidcError("no_email");
	const name = typeof claims.name === "string" && claims.name.trim() ? claims.name.trim().slice(0, 256) : null;
	return { email, name, returnTo: row.returnTo };
}
