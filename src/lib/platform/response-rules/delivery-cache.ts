// SHIELD: fast delivery to Edge — the per-server cache of each environment's
// access version (delivery.ts). No imports, so the stores that change what
// Edge is sent can drop an entry without an import cycle.

/** How long one server reuses a version it read. Bounds expiry and cross-server lag. */
export const DELIVERY_CACHE_MS = 2_000;
/** The most environments one server keeps a version for. */
export const DELIVERY_CACHE_MAX = 10_000;

type Entry = { at: number; version: string };

const entries = new Map<string, Entry>();
const inflight = new Map<string, Promise<string>>();
// Bumped by invalidate: a read that started before a change never refills the cache.
const generation = new Map<string, number>();

/**
 * The cached version, else one read through `load` (concurrent callers share
 * it). A failed read is never cached, so the next call tries again.
 */
export async function cachedVersion(databaseConfigId: string, load: () => Promise<string>, now = Date.now()): Promise<string> {
	const hit = entries.get(databaseConfigId);
	if (hit && now - hit.at < DELIVERY_CACHE_MS && now >= hit.at) return hit.version;
	const running = inflight.get(databaseConfigId);
	if (running) return running;
	const gen = generation.get(databaseConfigId) ?? 0;
	const p = load()
		.then((version) => {
			if ((generation.get(databaseConfigId) ?? 0) === gen) {
				entries.delete(databaseConfigId);
				if (entries.size >= DELIVERY_CACHE_MAX) {
					const oldest = entries.keys().next().value;
					if (oldest !== undefined) entries.delete(oldest);
				}
				entries.set(databaseConfigId, { at: now, version });
			}
			return version;
		})
		.finally(() => {
			if (inflight.get(databaseConfigId) === p) inflight.delete(databaseConfigId);
		});
	inflight.set(databaseConfigId, p);
	return p;
}

/** Drops the environment's version on this server: its next check reads it again. */
export function invalidateDelivery(databaseConfigId: string): void {
	entries.delete(databaseConfigId);
	inflight.delete(databaseConfigId);
	generation.set(databaseConfigId, (generation.get(databaseConfigId) ?? 0) + 1);
	if (generation.size > DELIVERY_CACHE_MAX) generation.clear();
}

/** Tests only. */
export function resetDeliveryCache(): void {
	entries.clear();
	inflight.clear();
	generation.clear();
}
