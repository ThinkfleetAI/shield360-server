import Redis from "ioredis";

// Rate limits that hold across every pod.
//
// A counter kept in one process's memory is a limit per pod: with N pods behind
// a load balancer, a client gets N times the allowance, and the more the
// platform scales the less the limit means. The count lives in Redis, which
// every pod shares.
//
// Keyed on who is calling, not where from. An IP address is the wrong key for a
// SaaS whose customers put a whole office behind one NAT — every machine in it
// would share a single allowance. Per-IP limits against abuse belong at the
// ingress, before traffic reaches a pod (see ARCHITECTURE.md); what is limited
// here is an authenticated identity, such as one enrolled machine.
//
// Without REDIS_URL — a single container, a laptop — it falls back to this
// process's memory, which on one process is the same thing.

export type LimitResult = {
	allowed: boolean;
	/** Requests left in the current window. */
	remaining: number;
	/** Milliseconds until the window resets. */
	resetMs: number;
};

export interface Limiter {
	consume(key: string, limit: number, windowMs: number): Promise<LimitResult>;
}

/**
 * Increments and reads the counter in one round trip, atomically.
 *
 * INCR then PEXPIRE as two commands has a gap: a pod that dies between them
 * leaves a counter that never expires and blocks that key forever. The script
 * sets the expiry in the same step that creates the counter.
 */
const CONSUME = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then
	redis.call('PEXPIRE', KEYS[1], ARGV[1])
end
local ttl = redis.call('PTTL', KEYS[1])
return { count, ttl }
`;

export class RedisLimiter implements Limiter {
	constructor(private readonly redis: Redis, private readonly prefix = "shield360:rl:") {}

	async consume(key: string, limit: number, windowMs: number): Promise<LimitResult> {
		const [count, ttl] = (await this.redis.eval(
			CONSUME,
			1,
			this.prefix + key,
			String(windowMs)
		)) as [number, number];
		return {
			allowed: count <= limit,
			remaining: Math.max(0, limit - count),
			resetMs: ttl > 0 ? ttl : windowMs,
		};
	}
}

/** The same windows, in this process's memory. Correct only with one process. */
export class MemoryLimiter implements Limiter {
	private readonly windows = new Map<string, { count: number; resetAt: number }>();
	private nextSweepAt = 0;

	async consume(key: string, limit: number, windowMs: number): Promise<LimitResult> {
		const now = Date.now();
		if (now >= this.nextSweepAt) {
			this.windows.forEach((window, k) => {
				if (window.resetAt <= now) this.windows.delete(k);
			});
			this.nextSweepAt = now + windowMs;
		}

		let window = this.windows.get(key);
		if (!window || window.resetAt <= now) {
			window = { count: 0, resetAt: now + windowMs };
			this.windows.set(key, window);
		}
		window.count += 1;
		return {
			allowed: window.count <= limit,
			remaining: Math.max(0, limit - window.count),
			resetMs: window.resetAt - now,
		};
	}
}

let shared: Limiter | undefined;

/**
 * The limiter this process should use.
 *
 * If Redis is configured but unreachable, requests are allowed rather than
 * refused. A rate limiter that takes the platform down when its own store is
 * down trades a possible flood for a certain outage.
 */
export function getLimiter(): Limiter {
	if (shared) return shared;
	const url = process.env.REDIS_URL;
	if (!url) {
		shared = new MemoryLimiter();
		return shared;
	}

	const redis = new Redis(url, {
		// Fail fast rather than queue: a request should not wait on Redis.
		maxRetriesPerRequest: 1,
		enableOfflineQueue: false,
		lazyConnect: false,
	});
	redis.on("error", () => {
		// Logged by the fail-open wrapper below, once per failed call.
	});
	const limiter = new RedisLimiter(redis);
	shared = {
		async consume(key, limit, windowMs) {
			try {
				return await limiter.consume(key, limit, windowMs);
			} catch (err) {
				console.warn(
					`Rate limiter unavailable, allowing: ${err instanceof Error ? err.message : String(err)}`
				);
				return { allowed: true, remaining: limit, resetMs: windowMs };
			}
		},
	};
	return shared;
}

/** For tests. */
export function setLimiter(limiter: Limiter | undefined): void {
	shared = limiter;
}
