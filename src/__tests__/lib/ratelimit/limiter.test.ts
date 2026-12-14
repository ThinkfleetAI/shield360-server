/**
 * @jest-environment node
 */

import Redis from "ioredis";
import { MemoryLimiter, RedisLimiter } from "@/lib/ratelimit/limiter";

describe("the in-memory limiter", () => {
	it("allows up to the limit and refuses after it", async () => {
		const limiter = new MemoryLimiter();
		const results = [];
		for (let i = 0; i < 4; i += 1) results.push(await limiter.consume("k", 3, 60_000));
		expect(results.map((r) => r.allowed)).toEqual([true, true, true, false]);
		expect(results[2].remaining).toBe(0);
	});

	it("keeps separate keys separate", async () => {
		const limiter = new MemoryLimiter();
		await limiter.consume("machine-a", 1, 60_000);
		expect((await limiter.consume("machine-a", 1, 60_000)).allowed).toBe(false);
		expect((await limiter.consume("machine-b", 1, 60_000)).allowed).toBe(true);
	});

	it("starts a fresh window once the last one ends", async () => {
		// A controlled clock: with a real 20 ms window, a busy test run could
		// let the window end between the first two calls.
		const now = jest.spyOn(Date, "now").mockReturnValue(1_000_000);
		try {
			const limiter = new MemoryLimiter();
			await limiter.consume("k", 1, 20);
			now.mockReturnValue(1_000_019);
			expect((await limiter.consume("k", 1, 20)).allowed).toBe(false);
			now.mockReturnValue(1_000_040);
			expect((await limiter.consume("k", 1, 20)).allowed).toBe(true);
		} finally {
			now.mockRestore();
		}
	});
});

// Against a real Redis, because the point is the property a mock cannot show:
// the limit holds across processes that share nothing but the store.
//
//   SHIELD360_REDIS_TEST_URL=redis://... npx jest limiter
const url = process.env.SHIELD360_REDIS_TEST_URL;
const describeWithRedis = url ? describe : describe.skip;

describeWithRedis("the Redis limiter", () => {
	const clients: Redis[] = [];
	const connect = () => {
		const client = new Redis(url as string);
		clients.push(client);
		return client;
	};
	const key = () => `it-${Date.now()}-${Math.random().toString(36).slice(2)}`;

	afterAll(async () => {
		await Promise.all(clients.map((client) => client.quit()));
	});

	// The whole reason for Redis: with a counter per process, three pods would
	// each allow the full limit and a client would get three times as much.
	it("holds one limit across several pods", async () => {
		const pods = [connect(), connect(), connect()].map((client) => new RedisLimiter(client));
		const k = key();

		const results = await Promise.all(
			Array.from({ length: 30 }, (_, i) => pods[i % pods.length].consume(k, 10, 60_000))
		);
		expect(results.filter((r) => r.allowed)).toHaveLength(10);
	});

	it("gives every counter an expiry, so a key can never be blocked forever", async () => {
		const client = connect();
		const k = key();
		await new RedisLimiter(client).consume(k, 5, 60_000);
		const ttl = await client.pttl(`shield360:rl:${k}`);
		expect(ttl).toBeGreaterThan(0);
		expect(ttl).toBeLessThanOrEqual(60_000);
	});

	it("resets when the window ends", async () => {
		const limiter = new RedisLimiter(connect());
		const k = key();
		await limiter.consume(k, 1, 100);
		expect((await limiter.consume(k, 1, 100)).allowed).toBe(false);
		await new Promise((resolve) => setTimeout(resolve, 150));
		expect((await limiter.consume(k, 1, 100)).allowed).toBe(true);
	});
});
