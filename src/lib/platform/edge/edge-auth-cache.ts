import { timingSafeEqual } from "crypto";
import { authenticateCollector, hashSecret, type AuthenticatedCollector } from "@/lib/platform/collector/enrollment";

// SHIELD: fast delivery to Edge — GET /api/edge/decisions is asked every few
// seconds by every Edge instance, so the device it authenticates is kept in
// memory for a short while instead of read on each check. Only accepted
// credentials are kept, under the token's hash (never the token), and the
// stored hash is compared in constant time on every use. A revoked instance
// keeps reading a version string (nothing else) for at most EDGE_AUTH_CACHE_MS
// on a server that saw it before; every other route reads the device each time.

export const EDGE_AUTH_CACHE_MS = 30_000;
const EDGE_AUTH_CACHE_MAX = 10_000;

type Entry = { at: number; hash: Buffer; collector: AuthenticatedCollector };

const entries = new Map<string, Entry>();

/** The authenticated device for a token, from this server's short cache or the database. */
export async function authenticateCollectorCached(token: string | null | undefined, now = Date.now()): Promise<AuthenticatedCollector | null> {
	if (!token) return null;
	const key = hashSecret(token);
	const hit = entries.get(key);
	if (hit && now - hit.at < EDGE_AUTH_CACHE_MS && now >= hit.at) {
		const presented = Buffer.from(key, "hex");
		if (presented.length === hit.hash.length && timingSafeEqual(presented, hit.hash)) return hit.collector;
	}
	entries.delete(key);
	const collector = await authenticateCollector(token);
	if (!collector) return null;
	if (entries.size >= EDGE_AUTH_CACHE_MAX) {
		const oldest = entries.keys().next().value;
		if (oldest !== undefined) entries.delete(oldest);
	}
	entries.set(key, { at: now, hash: Buffer.from(key, "hex"), collector });
	return collector;
}

/** Tests only. */
export function resetEdgeAuthCache(): void {
	entries.clear();
}
