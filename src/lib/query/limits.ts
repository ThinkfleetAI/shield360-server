import getMessage from "@/constants/messages";
import { QueryError } from "@/lib/query/errors";

// SHIELD: query engine — what one request may cost.
//
// Production ClickHouse is small (two threads), and a query language lets
// anyone ask for a lot. So every read is bounded before it runs: how many
// queries and formulas, how many steps, how long a window, how many buckets
// and rows a selector may return, how many series a result may hold, and how
// long ClickHouse may spend. An organisation's requests are rate limited, and
// identical requests within a few seconds share one answer. Every refusal says
// which limit and what to change.

export const QUERY_LIMITS = Object.freeze({
	maxQueries: 8,
	maxFormulas: 8,
	/** Steps in a range query (points per series). */
	maxSteps: 1_100,
	/** The longest window a query may cover, offsets and ranges included. */
	maxSpanMs: 32 * 86_400_000,
	minStepMs: 1_000,
	/** Series in any one result. */
	maxSeries: 500,
	/** Buckets one selector is read in (its grid, plan.ts). */
	maxBuckets: 6_000,
	/** Rows one selector's read may return (series × buckets). */
	maxFetchRows: 200_000,
	/** ClickHouse's own limit per read, in seconds. */
	timeoutSeconds: 15,
	/** Requests per organisation per minute. */
	ratePerMinute: 60,
	cacheTtlMs: 15_000,
	cacheEntries: 200,
});

const m = () => getMessage();

/** Settings every read carries, so ClickHouse itself stops a read that runs away. */
export function readSettings(): Record<string, string | number> {
	return {
		max_execution_time: QUERY_LIMITS.timeoutSeconds,
		timeout_overflow_mode: "throw",
		max_result_rows: QUERY_LIMITS.maxFetchRows + 1,
		result_overflow_mode: "throw",
	};
}

type Bucket = { tokens: number; at: number };
const buckets = new Map<string, Bucket>();

/** A token bucket per organisation: throws 429 when it is empty. `now` for tests. */
export function takeRateToken(organisationId: string, now = Date.now()): void {
	const rate = QUERY_LIMITS.ratePerMinute;
	const b = buckets.get(organisationId) ?? { tokens: rate, at: now };
	b.tokens = Math.min(rate, b.tokens + ((now - b.at) / 60_000) * rate);
	b.at = now;
	if (b.tokens < 1) {
		buckets.set(organisationId, b);
		throw new QueryError(429, "rate_limited", m().QUERY_RATE_LIMITED);
	}
	b.tokens -= 1;
	buckets.set(organisationId, b);
	if (buckets.size > 10_000) buckets.delete(buckets.keys().next().value as string);
}

export function resetRateLimits(): void {
	buckets.clear();
}

const cache = new Map<string, { at: number; value: Promise<unknown> }>();

/** A short cache of answers, keyed by everything that changes one (tenant, what the caller may see, the request). */
export function cached<T>(key: string, load: () => Promise<T>, now = Date.now()): Promise<T> {
	const hit = cache.get(key);
	if (hit && now - hit.at < QUERY_LIMITS.cacheTtlMs) return hit.value as Promise<T>;
	const value = load();
	cache.set(key, { at: now, value });
	// A failure is not kept.
	value.catch(() => cache.delete(key));
	while (cache.size > QUERY_LIMITS.cacheEntries) cache.delete(cache.keys().next().value as string);
	return value;
}

export function clearQueryCache(): void {
	cache.clear();
}
