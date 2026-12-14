// SHIELD: the API-key binding a request may act on.
//
// Ported from upstream (feat/realtime-nats 1c33cb6, helpers/server/api-key-binding.ts)
// and extended to every Shield360 reader of `x-database-config-id`.
//
// Middleware sets `x-database-config-id` after verifying the Bearer key, but a
// header is not proof on its own: if middleware is ever skipped (for example
// CVE-2025-29927, `x-middleware-subrequest`) or forwards the client's headers
// instead of its own, a caller could set it directly and name another
// tenant's database config. So the binding counts only when the same request
// carries a live API key whose database config is that id. Nothing here trusts
// the header alone.

import { MIDDLEWARE_DATABASE_CONFIG_HEADER } from "@/constants/shield360-context";
import type { APIKeyInfo } from "@/lib/platform/api-keys";

type HeaderSource = { get(name: string): string | null };
type Source = { headers?: HeaderSource | null } | HeaderSource | null | undefined;

export type VerifiedApiKey = APIKeyInfo & { databaseConfigId: string };

type KeyLookup = Awaited<ReturnType<typeof import("@/lib/platform/api-keys").getAPIKeyInfo>>;

// One lookup per request even when several wrappers ask: first per object
// handed in, then per request (below), since a route's `request` and the
// `headers()` store are different objects for the same request.
const verified = new WeakMap<object, Promise<VerifiedApiKey | undefined>>();

// Per request, keyed by the request's own `headers()` store, which Next.js
// creates once per request; inside it, by the key's SHA-256, so a lookup is
// only ever reused for the same key. Entries go when the request does.
const lookups = new WeakMap<object, Map<string, Promise<KeyLookup>>>();

async function requestScope(): Promise<object | undefined> {
	try {
		const { headers } = await import("next/headers");
		// SHIELD: Next.js 15 — headers() is async; it resolves to the same store per request.
		const store = await headers();
		return store && typeof store === "object" ? store : undefined;
	} catch {
		// Outside a request (scripts, cron helpers, tests): no shared scope.
		return undefined;
	}
}

async function sha256Hex(value: string): Promise<string> {
	const { createHash } = await import("crypto");
	return createHash("sha256").update(value, "utf8").digest("hex");
}

/**
 * `getAPIKeyInfo` once per request and key. Every route-side lookup of a
 * Bearer key goes through here, so a request does one lookup however many
 * helpers ask. It never records use: middleware verified the key through
 * `/api/auth/verify-key` first, and that records it.
 */
export async function getAPIKeyInfoForRequest(apiKey: string): Promise<KeyLookup> {
	// Lazy: the API key module pulls in Prisma, and this helper sits on shared
	// import paths (route wrappers, telemetry source resolution).
	const { getAPIKeyInfo } = await import("@/lib/platform/api-keys");
	const lookup = () => getAPIKeyInfo({ apiKey, recordUse: false });
	const scope = await requestScope();
	if (!scope) return lookup();
	let byKey = lookups.get(scope);
	if (!byKey) {
		byKey = new Map();
		lookups.set(scope, byKey);
	}
	const keyHash = await sha256Hex(apiKey);
	let pending = byKey.get(keyHash);
	if (!pending) {
		pending = lookup();
		byKey.set(keyHash, pending);
	}
	return pending;
}

function headersOf(source: Source): HeaderSource | undefined {
	if (!source || typeof source !== "object") return undefined;
	if (typeof (source as HeaderSource).get === "function") return source as HeaderSource;
	const headers = (source as { headers?: HeaderSource | null }).headers;
	return headers && typeof headers.get === "function" ? headers : undefined;
}

/** The Bearer token on a request, or undefined. */
export function bearerToken(headers: HeaderSource | undefined): string | undefined {
	const authorization = headers?.get("authorization") || headers?.get("Authorization") || "";
	if (!authorization.startsWith("Bearer ")) return undefined;
	return authorization.slice("Bearer ".length).trim() || undefined;
}

async function verify(headers: HeaderSource): Promise<VerifiedApiKey | undefined> {
	const bound = headers.get(MIDDLEWARE_DATABASE_CONFIG_HEADER)?.trim();
	if (!bound) return undefined;
	const apiKey = bearerToken(headers);
	if (!apiKey) return undefined;
	const [err, info] = await getAPIKeyInfoForRequest(apiKey);
	if (err || !info || info.databaseConfigId !== bound) return undefined;
	return info as VerifiedApiKey;
}

/**
 * The live API key this request is authenticated with, when the middleware
 * binding (`x-database-config-id`) names that key's own database config;
 * otherwise undefined. Accepts a Request or a headers store.
 */
export function getVerifiedApiKey(source: Source): Promise<VerifiedApiKey | undefined> {
	const headers = headersOf(source);
	if (!headers) return Promise.resolve(undefined);
	const cacheKey = source as object;
	let pending = verified.get(cacheKey);
	if (!pending) {
		pending = verify(headers).catch(() => undefined);
		verified.set(cacheKey, pending);
	}
	return pending;
}

/** The database config an API-key request is bound to, or undefined. */
export async function getVerifiedApiKeyDatabaseConfigId(source: Source): Promise<string | undefined> {
	return (await getVerifiedApiKey(source))?.databaseConfigId;
}
