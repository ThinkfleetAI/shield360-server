/**
 * @jest-environment node
 *
 * One ClickHouse pool per database config, reused for every query. A new pool
 * per query leaked five clients each time and, under the AI inventory scan,
 * ran production out of connections (2026-09-29).
 */
jest.mock("@clickhouse/client", () => ({
	createClient: jest.fn(() => ({ close: jest.fn(async () => undefined), ping: jest.fn(async () => ({ success: true })) })),
}));

import createClickhousePool, { closeClickhousePools } from "@/lib/platform/clickhouse/clickhouse-client";
import { createClient } from "@clickhouse/client";
import type { DatabaseConfig } from "@prisma/client";

const config = (overrides: Partial<DatabaseConfig> = {}) =>
	({
		id: "cfg-1",
		name: "prod",
		host: "http://clickhouse",
		port: "8123",
		database: "shield360",
		username: "shield360",
		password: "secret",
		query: "",
		updatedAt: new Date("2026-09-29T00:00:00Z"),
		...overrides,
	}) as unknown as DatabaseConfig;

afterEach(async () => {
	await closeClickhousePools();
	(createClient as jest.Mock).mockClear();
});

describe("ClickHouse pools", () => {
	it("gives every query for a config the same pool", () => {
		const first = createClickhousePool(config());
		expect(createClickhousePool(config())).toBe(first);
		expect(createClickhousePool(config({ id: "cfg-2" }))).not.toBe(first);
	});

	it("opens no clients until one is needed, and keeps at most the maximum", async () => {
		const pool = createClickhousePool(config());
		expect(pool.min).toBe(0);
		expect(pool.max).toBe(20);
		expect(createClient).not.toHaveBeenCalled();
		const client = await pool.acquire();
		expect(createClient).toHaveBeenCalledTimes(1);
		await pool.release(client);
		// Borrowing again reuses the client instead of making another.
		await pool.release(await pool.acquire());
		expect(createClient).toHaveBeenCalledTimes(1);
	});

	it("replaces the pool when the connection settings change", async () => {
		const old = createClickhousePool(config());
		const drain = jest.spyOn(old, "drain");
		const fresh = createClickhousePool(config({ updatedAt: new Date("2026-09-29T01:00:00Z") }));
		expect(fresh).not.toBe(old);
		expect(drain).toHaveBeenCalled();
		expect(createClickhousePool(config({ updatedAt: new Date("2026-09-29T01:00:00Z") }))).toBe(fresh);
	});

	it("queues a burst beyond the maximum instead of refusing it", async () => {
		const pool = createClickhousePool(config());
		const held = await Promise.all(Array.from({ length: 20 }, () => pool.acquire()));
		// Twenty more wait their turn; before, anything past five waiting was refused.
		const waiting = Array.from({ length: 20 }, () => pool.acquire());
		expect(pool.pending).toBe(20);
		for (const client of held) await pool.release(client);
		const served = await Promise.all(waiting);
		expect(served).toHaveLength(20);
		for (const client of served) await pool.release(client);
	});
});
