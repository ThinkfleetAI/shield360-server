import Redis from "ioredis";

// SHIELD: a small JSON cache every replica shares.
//
// A Map in one process is a cache per pod: with N web pods, each computes the
// same expensive answer N times, and a change made on one pod leaves the
// others serving the old answer until their copy expires. The values live in
// Redis (REDIS_URL, the same ElastiCache the rate limiter, the AI security
// counters and the OpenShell resend memory use), which every pod shares.
//
// Without REDIS_URL — one container, a laptop, self-hosted without Redis — it
// falls back to this process's memory, which on one process is the same thing.
// If Redis cannot be reached a read is a miss and a write is dropped: a cache
// that takes a page down when its store is down trades a slow page for an
// outage.
//
// Callers make keys that change when what the value was computed from
// changes (a version, a hash), so no replica ever needs telling to forget.
// Values are JSON; one larger than MAX_VALUE_BYTES is not cached.

export const MAX_VALUE_BYTES = 512 * 1024;
const MAX_MEMORY_ENTRIES = 500;

export interface SharedJsonCache {
	get<T>(key: string): Promise<T | null>;
	set(key: string, value: unknown, ttlMs: number): Promise<void>;
	delete(key: string): Promise<void>;
}

/** The same entries, in this process's memory. Correct only with one process. */
export class MemoryJsonCache implements SharedJsonCache {
	private readonly entries = new Map<string, { until: number; json: string }>();

	constructor(private readonly clock: () => number = Date.now, private readonly maxEntries = MAX_MEMORY_ENTRIES) {}

	async get<T>(key: string): Promise<T | null> {
		const hit = this.entries.get(key);
		if (!hit) return null;
		if (hit.until <= this.clock()) {
			this.entries.delete(key);
			return null;
		}
		// A copy: a caller changing what it got never changes the cached value.
		return JSON.parse(hit.json) as T;
	}

	async set(key: string, value: unknown, ttlMs: number): Promise<void> {
		const json = JSON.stringify(value);
		if (json === undefined || Buffer.byteLength(json) > MAX_VALUE_BYTES || ttlMs <= 0) return;
		this.entries.delete(key);
		while (this.entries.size >= this.maxEntries) this.entries.delete(this.entries.keys().next().value as string);
		this.entries.set(key, { until: this.clock() + ttlMs, json });
	}

	async delete(key: string): Promise<void> {
		this.entries.delete(key);
	}
}

export class RedisJsonCache implements SharedJsonCache {
	constructor(private readonly redis: Pick<Redis, "get" | "set" | "del">, private readonly prefix = "shield360:cache:") {}

	async get<T>(key: string): Promise<T | null> {
		const raw = await this.redis.get(this.prefix + key);
		if (raw === null) return null;
		try {
			return JSON.parse(raw) as T;
		} catch {
			return null;
		}
	}

	async set(key: string, value: unknown, ttlMs: number): Promise<void> {
		const json = JSON.stringify(value);
		if (json === undefined || Buffer.byteLength(json) > MAX_VALUE_BYTES || ttlMs <= 0) return;
		await this.redis.set(this.prefix + key, json, "PX", Math.ceil(ttlMs));
	}

	async delete(key: string): Promise<void> {
		await this.redis.del(this.prefix + key);
	}
}

/** Fail open: an unreachable store is a miss, a dropped write, a delete that did nothing. */
export class FailOpenJsonCache implements SharedJsonCache {
	private warnedAt = 0;

	constructor(private readonly inner: SharedJsonCache) {}

	private warn(err: unknown) {
		const now = Date.now();
		if (now - this.warnedAt < 60_000) return;
		this.warnedAt = now;
		// The kind only: a driver message can carry the host.
		console.warn(`Shared cache unavailable, computing instead: ${err instanceof Error ? err.name : "error"}`);
	}

	async get<T>(key: string): Promise<T | null> {
		try {
			return await this.inner.get<T>(key);
		} catch (err) {
			this.warn(err);
			return null;
		}
	}

	async set(key: string, value: unknown, ttlMs: number): Promise<void> {
		try {
			await this.inner.set(key, value, ttlMs);
		} catch (err) {
			this.warn(err);
		}
	}

	async delete(key: string): Promise<void> {
		try {
			await this.inner.delete(key);
		} catch (err) {
			this.warn(err);
		}
	}
}

let shared: SharedJsonCache | undefined;

/** The cache this process uses: Redis when REDIS_URL is set, else memory. */
export function getSharedJsonCache(): SharedJsonCache {
	if (shared) return shared;
	const url = process.env.REDIS_URL;
	if (!url) {
		shared = new MemoryJsonCache();
		return shared;
	}
	// Fail fast rather than queue: a page should not wait on Redis.
	const redis = new Redis(url, { maxRetriesPerRequest: 1, enableOfflineQueue: false, lazyConnect: false });
	redis.on("error", () => {
		// Absorbed per call by FailOpenJsonCache.
	});
	shared = new FailOpenJsonCache(new RedisJsonCache(redis));
	return shared;
}

/** For tests. */
export function setSharedJsonCache(cache: SharedJsonCache | undefined): void {
	shared = cache;
}

const inFlight = new Map<string, Promise<unknown>>();

/**
 * The cached value for `key`, or `compute()`'s, stored for `ttlMs`. Concurrent
 * misses for one key in this process share one computation, so a burst of
 * page loads on one pod costs one read; other pods find it in the cache once
 * it is stored.
 */
export async function cachedJson<T>(key: string, ttlMs: number, compute: () => Promise<T>, options: { fresh?: boolean; cache?: SharedJsonCache } = {}): Promise<T> {
	const cache = options.cache ?? getSharedJsonCache();
	if (!options.fresh) {
		const hit = await cache.get<T>(key);
		if (hit !== null) return hit;
		const running = inFlight.get(key);
		if (running) return running as Promise<T>;
	}
	const run = (async () => {
		const value = await compute();
		await cache.set(key, value, ttlMs);
		return value;
	})();
	inFlight.set(key, run);
	try {
		return await run;
	} finally {
		if (inFlight.get(key) === run) inFlight.delete(key);
	}
}
