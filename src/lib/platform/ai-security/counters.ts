import { createHmac } from "crypto";
import Redis from "ioredis";

// SHIELD: AI app security — the shared counters behind per end-user and
// per-tenant limits.
//
// SDKs count locally and send what they counted every few seconds
// (POST /api/ai-security/limits/sync); this adds each delta to the counter of
// its window (requests per UTC minute, tokens and cost per UTC day) and
// answers with the totals, so every process of an app learns what the others
// used. Counters live in Redis when REDIS_URL is set (shared by every pod),
// else in this process's memory. Keys are keyed hashes of the app, tenant and
// user: an end user's id never sits in Redis.
//
// Fails open: a counter store that is down answers with the SDK's own deltas,
// and the SDKs keep enforcing on their local counts.
//
// Must stay in sync with: sdk/typescript/src/ai-security/limits.ts

export type SyncEntry = {
	scope: "user" | "tenant";
	tenantId: string;
	userId?: string;
	minute: number;
	day: number;
	requests: number;
	tokens: number;
	costMicros: number;
};

export type SyncTotal = SyncEntry;

const MINUTE_TTL_S = 180;
const DAY_TTL_S = 2 * 86_400;

export interface CounterStore {
	/** Adds each delta and returns the new totals, in order. */
	add(items: { key: string; delta: number; ttlSeconds: number }[]): Promise<number[]>;
}

export class MemoryCounterStore implements CounterStore {
	private readonly values = new Map<string, { value: number; expiresAt: number }>();
	constructor(private readonly now: () => number = Date.now) {}
	async add(items: { key: string; delta: number; ttlSeconds: number }[]): Promise<number[]> {
		const t = this.now();
		if (this.values.size > 100_000) this.values.forEach((v, k) => v.expiresAt <= t && this.values.delete(k));
		return items.map(({ key, delta, ttlSeconds }) => {
			const cur = this.values.get(key);
			const value = (cur && cur.expiresAt > t ? cur.value : 0) + delta;
			this.values.set(key, { value, expiresAt: cur && cur.expiresAt > t ? cur.expiresAt : t + ttlSeconds * 1000 });
			return value;
		});
	}
}

const INCR = `
local out = {}
for i = 1, #KEYS do
	local v = redis.call('INCRBY', KEYS[i], ARGV[i * 2 - 1])
	if v == tonumber(ARGV[i * 2 - 1]) then redis.call('EXPIRE', KEYS[i], ARGV[i * 2]) end
	out[i] = v
end
return out
`;

export class RedisCounterStore implements CounterStore {
	constructor(private readonly redis: Redis, private readonly prefix = "shield360:aisec:") {}
	async add(items: { key: string; delta: number; ttlSeconds: number }[]): Promise<number[]> {
		if (!items.length) return [];
		const keys = items.map((i) => this.prefix + i.key);
		const args = items.flatMap((i) => [String(Math.round(i.delta)), String(i.ttlSeconds)]);
		return (await this.redis.eval(INCR, keys.length, ...keys, ...args)) as number[];
	}
}

let shared: CounterStore | undefined;

export function counterStore(): CounterStore {
	if (shared) return shared;
	const url = process.env.REDIS_URL;
	if (!url) {
		shared = new MemoryCounterStore();
		return shared;
	}
	const redis = new Redis(url, { maxRetriesPerRequest: 1, enableOfflineQueue: false });
	redis.on("error", () => undefined);
	shared = new RedisCounterStore(redis);
	return shared;
}

/** For tests. */
export function setCounterStore(store: CounterStore | undefined) {
	shared = store;
}

const MAX_ID = 256;
const ID = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= MAX_ID && !/[\u0000-\u001f]/.test(v);
const count = (v: unknown, max: number) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.min(Math.round(v), max) : 0);

/** The entries of a sync request that are well formed, or null when the request is not one. */
export function parseSyncEntries(input: unknown, now = Date.now()): SyncEntry[] | null {
	if (!Array.isArray(input) || input.length > 5000) return null;
	const minuteNow = Math.floor(now / 60_000);
	const dayNow = Math.floor(now / 86_400_000);
	const out: SyncEntry[] = [];
	for (const raw of input) {
		if (!raw || typeof raw !== "object") return null;
		const e = raw as Record<string, unknown>;
		if ((e.scope !== "user" && e.scope !== "tenant") || !ID(e.tenantId)) return null;
		if (e.scope === "user" && !ID(e.userId)) return null;
		const minute = typeof e.minute === "number" ? e.minute : NaN;
		const day = typeof e.day === "number" ? e.day : NaN;
		// Only the current windows (and the one just ended) are counted; a skewed clock cannot write ahead.
		if (!(minute >= minuteNow - 1 && minute <= minuteNow + 1) || !(day >= dayNow - 1 && day <= dayNow + 1)) continue;
		out.push({
			scope: e.scope,
			tenantId: e.tenantId,
			...(e.scope === "user" ? { userId: e.userId as string } : {}),
			minute,
			day,
			requests: count(e.requests, 1_000_000),
			tokens: count(e.tokens, 1e10),
			costMicros: count(e.costMicros, 1e12),
		});
	}
	return out;
}

function keyHash(secret: string, databaseConfigId: string, app: string, e: SyncEntry): string {
	return createHmac("sha256", secret || "shield360-ai-security")
		.update(`${databaseConfigId}\u0000${app}\u0000${e.scope}\u0000${e.tenantId}\u0000${e.userId || ""}`)
		.digest("hex")
		.slice(0, 40);
}

/** Adds the deltas and returns the totals across every process of the app. */
export async function syncCounters(databaseConfigId: string, app: string, entries: SyncEntry[], secret: string, store = counterStore()): Promise<SyncTotal[]> {
	const items = entries.flatMap((e) => {
		const k = keyHash(secret, databaseConfigId, app, e);
		return [
			{ key: `${k}:m:${e.minute}:r`, delta: e.requests, ttlSeconds: MINUTE_TTL_S },
			{ key: `${k}:d:${e.day}:t`, delta: e.tokens, ttlSeconds: DAY_TTL_S },
			{ key: `${k}:d:${e.day}:c`, delta: e.costMicros, ttlSeconds: DAY_TTL_S },
		];
	});
	let totals: number[];
	try {
		totals = await store.add(items);
	} catch {
		return entries; // fail open: the SDK keeps its own counts
	}
	return entries.map((e, i) => ({ ...e, requests: totals[i * 3], tokens: totals[i * 3 + 1], costMicros: totals[i * 3 + 2] }));
}
