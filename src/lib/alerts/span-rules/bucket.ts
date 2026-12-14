// SHIELD: a token bucket per key — how many span-rule findings a database
// config may raise per minute, whichever path they come from. A burst up to
// the capacity is allowed; after that, findings are refused until tokens
// refill. Kept in memory per process: it bounds the work one pod does, and the
// collector applies its own bucket before it ever posts.

export class TokenBuckets {
	private readonly buckets = new Map<string, { tokens: number; at: number }>();

	constructor(
		private readonly perMinute: number,
		private readonly capacity: number = perMinute,
		private readonly maxKeys = 10_000
	) {}

	/** Takes one token for `key` at `now` (ms); false when none is left. */
	take(key: string, now: number = Date.now()): boolean {
		let bucket = this.buckets.get(key);
		if (!bucket) {
			if (this.buckets.size >= this.maxKeys) this.buckets.clear();
			bucket = { tokens: this.capacity, at: now };
			this.buckets.set(key, bucket);
		}
		const refill = ((now - bucket.at) / 60_000) * this.perMinute;
		bucket.tokens = Math.min(this.capacity, bucket.tokens + Math.max(0, refill));
		bucket.at = now;
		if (bucket.tokens < 1) return false;
		bucket.tokens -= 1;
		return true;
	}

	reset() {
		this.buckets.clear();
	}
}

/** Findings per minute per database config, from SHIELD360_SPAN_ALERTS_PER_MINUTE (default 120, at most 6000). */
export function findingsPerMinute(env: Record<string, string | undefined> = process.env): number {
	const n = Number(env.SHIELD360_SPAN_ALERTS_PER_MINUTE);
	return Number.isInteger(n) && n >= 1 ? Math.min(n, 6000) : 120;
}
