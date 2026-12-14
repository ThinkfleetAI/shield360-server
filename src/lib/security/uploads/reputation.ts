import type { ReputationProvider } from "./shared";

// SHIELD: uploads — hash reputation (sdk/rasp/README.md `deepScan.reputation`).
// An app sends Shield360 a SHA-256, never the file; Shield360 asks the
// provider the organization chose, with its key, which never leaves the
// platform and is never logged. Only fixed provider URLs are called. Answers
// are cached per environment for an hour.

export type ReputationVerdict = "malicious" | "suspicious" | "clean" | "unknown";
export type ReputationLookup = (provider: ReputationProvider, key: string, sha256: string, fetchImpl?: typeof fetch) => Promise<ReputationVerdict>;

const TIMEOUT_MS = 5000;
const CACHE_TTL_MS = 60 * 60 * 1000;
const CACHE_MAX = 5000;
const cache = new Map<string, { verdict: ReputationVerdict; until: number }>();

export class ReputationUnavailable extends Error {
	constructor() {
		super("reputation provider unavailable");
		this.name = "ReputationUnavailable";
		Object.setPrototypeOf(this, ReputationUnavailable.prototype);
	}
}

async function call(url: string, init: RequestInit, fetchImpl: typeof fetch): Promise<Response> {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
	try {
		return await fetchImpl(url, { ...init, signal: controller.signal, redirect: "error", cache: "no-store" });
	} catch {
		throw new ReputationUnavailable();
	} finally {
		clearTimeout(timer);
	}
}

/** Asks one provider about a hash. Throws ReputationUnavailable when it cannot answer. */
export const lookupHash: ReputationLookup = async (provider, key, sha256, fetchImpl = fetch) => {
	if (provider === "virustotal") {
		const res = await call(`https://www.virustotal.com/api/v3/files/${sha256}`, { headers: { "x-apikey": key, accept: "application/json" } }, fetchImpl);
		if (res.status === 404) return "unknown";
		if (!res.ok) throw new ReputationUnavailable();
		const body = (await res.json().catch(() => null)) as { data?: { attributes?: { last_analysis_stats?: { malicious?: unknown; suspicious?: unknown } } } } | null;
		const stats = body?.data?.attributes?.last_analysis_stats;
		const malicious = typeof stats?.malicious === "number" ? stats.malicious : 0;
		const suspicious = typeof stats?.suspicious === "number" ? stats.suspicious : 0;
		return malicious >= 3 ? "malicious" : malicious + suspicious > 0 ? "suspicious" : "clean";
	}
	const res = await call(
		"https://mb-api.abuse.ch/api/v1/",
		{ method: "POST", headers: { "Auth-Key": key, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ query: "get_info", hash: sha256 }).toString() },
		fetchImpl
	);
	if (!res.ok) throw new ReputationUnavailable();
	const body = (await res.json().catch(() => null)) as { query_status?: unknown } | null;
	if (body?.query_status === "ok") return "malicious";
	if (body?.query_status === "hash_not_found" || body?.query_status === "no_results") return "unknown";
	throw new ReputationUnavailable();
};

/** The verdict for a hash in one environment, cached an hour. */
export async function reputationVerdict(databaseConfigId: string, creds: { provider: ReputationProvider; key: string }, sha256: string, lookup: ReputationLookup = lookupHash, now = Date.now()): Promise<ReputationVerdict> {
	const k = `${databaseConfigId}\u0000${creds.provider}\u0000${sha256}`;
	const hit = cache.get(k);
	if (hit && hit.until > now) return hit.verdict;
	const verdict = await lookup(creds.provider, creds.key, sha256);
	if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value as string);
	cache.set(k, { verdict, until: now + CACHE_TTL_MS });
	return verdict;
}

/** Tests only. */
export function clearReputationCache(): void {
	cache.clear();
}
