/**
 * @jest-environment node
 *
 * SHIELD: the JSON cache every replica shares — Redis when REDIS_URL is set,
 * memory otherwise; entries expire, copies are returned, oversized values are
 * not stored, an unreachable store is a miss (never an outage), and
 * concurrent misses in one process compute once.
 */
import { cachedJson, FailOpenJsonCache, MAX_VALUE_BYTES, MemoryJsonCache, RedisJsonCache, type SharedJsonCache } from "@/lib/cache/shared-json-cache";

function fakeRedis() {
	const store = new Map<string, { value: string; px: number }>();
	return {
		store,
		get: jest.fn(async (k: string) => store.get(k)?.value ?? null),
		set: jest.fn(async (k: string, value: string, _mode: string, px: number) => {
			store.set(k, { value, px });
			return "OK";
		}),
		del: jest.fn(async (k: string) => (store.delete(k) ? 1 : 0)),
	};
}

describe("MemoryJsonCache", () => {
	it("expires entries, returns copies and refuses oversized values", async () => {
		let now = 1_000;
		const cache = new MemoryJsonCache(() => now);
		await cache.set("k", { a: [1] }, 100);
		const got = await cache.get<{ a: number[] }>("k");
		got!.a.push(2);
		expect(await cache.get("k")).toEqual({ a: [1] });
		now += 100;
		expect(await cache.get("k")).toBeNull();
		await cache.set("big", "x".repeat(MAX_VALUE_BYTES + 1), 1000);
		expect(await cache.get("big")).toBeNull();
		await cache.set("zero", 1, 0);
		expect(await cache.get("zero")).toBeNull();
	});

	it("holds a bounded number of entries, dropping the oldest", async () => {
		const cache = new MemoryJsonCache(Date.now, 2);
		await cache.set("a", 1, 1000);
		await cache.set("b", 2, 1000);
		await cache.set("c", 3, 1000);
		expect([await cache.get("a"), await cache.get("b"), await cache.get("c")]).toEqual([null, 2, 3]);
	});
});

describe("RedisJsonCache", () => {
	it("stores JSON under its prefix with a millisecond expiry, and reads it back", async () => {
		const redis = fakeRedis();
		const cache = new RedisJsonCache(redis as never);
		await cache.set("waf:1", { ok: true }, 600_000);
		expect(redis.set).toHaveBeenCalledWith("shield360:cache:waf:1", JSON.stringify({ ok: true }), "PX", 600_000);
		expect(await cache.get("waf:1")).toEqual({ ok: true });
		await cache.delete("waf:1");
		expect(await cache.get("waf:1")).toBeNull();
	});

	it("treats a value it cannot parse as a miss and never stores an oversized one", async () => {
		const redis = fakeRedis();
		redis.store.set("shield360:cache:bad", { value: "{not json", px: 1 });
		const cache = new RedisJsonCache(redis as never);
		expect(await cache.get("bad")).toBeNull();
		await cache.set("big", "x".repeat(MAX_VALUE_BYTES + 1), 1000);
		expect(redis.set).not.toHaveBeenCalled();
	});
});

describe("FailOpenJsonCache", () => {
	it("an unreachable store is a miss and a dropped write, never an error", async () => {
		const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
		const down: SharedJsonCache = {
			get: async () => {
				throw new Error("ECONNREFUSED 10.0.0.1:6379");
			},
			set: async () => {
				throw new Error("down");
			},
			delete: async () => {
				throw new Error("down");
			},
		};
		const cache = new FailOpenJsonCache(down);
		await expect(cache.get("k")).resolves.toBeNull();
		await expect(cache.set("k", 1, 1000)).resolves.toBeUndefined();
		await expect(cache.delete("k")).resolves.toBeUndefined();
		// The kind only, never the host.
		expect(String(warn.mock.calls[0]?.[0])).not.toContain("10.0.0.1");
		expect(await cachedJson("k", 1000, async () => 42, { cache })).toBe(42);
		warn.mockRestore();
	});
});

describe("cachedJson", () => {
	it("computes on a miss, serves the hit, recomputes when fresh is asked for", async () => {
		const cache = new MemoryJsonCache();
		let calls = 0;
		const compute = jest.fn(async (): Promise<{ n: number }> => ({ n: ++calls }));
		expect(await cachedJson("k", 1000, compute, { cache })).toEqual({ n: 1 });
		expect(await cachedJson("k", 1000, compute, { cache })).toEqual({ n: 1 });
		expect(await cachedJson("k", 1000, compute, { cache, fresh: true })).toEqual({ n: 2 });
		expect(await cachedJson("k", 1000, compute, { cache })).toEqual({ n: 2 });
		expect(compute).toHaveBeenCalledTimes(2);
	});

	it("concurrent misses for one key share one computation; a failure is not cached", async () => {
		const cache = new MemoryJsonCache();
		let release!: () => void;
		const gate = new Promise<void>((r) => (release = r));
		const compute = jest.fn(async () => {
			await gate;
			return "v";
		});
		const both = Promise.all([cachedJson("same", 1000, compute, { cache }), cachedJson("same", 1000, compute, { cache })]);
		release();
		expect(await both).toEqual(["v", "v"]);
		expect(compute).toHaveBeenCalledTimes(1);
		await expect(cachedJson("fails", 1000, async () => Promise.reject(new Error("read failed")), { cache })).rejects.toThrow("read failed");
		expect(await cachedJson("fails", 1000, async () => "ok", { cache })).toBe("ok");
	});

	it("two replicas sharing one store: the second finds the first's answer", async () => {
		const redis = fakeRedis();
		const podA = new RedisJsonCache(redis as never);
		const podB = new RedisJsonCache(redis as never);
		const compute = jest.fn(async () => ({ proposals: 3 }));
		await cachedJson("env:1", 600_000, compute, { cache: podA });
		expect(await cachedJson("env:1", 600_000, compute, { cache: podB })).toEqual({ proposals: 3 });
		expect(compute).toHaveBeenCalledTimes(1);
	});
});
