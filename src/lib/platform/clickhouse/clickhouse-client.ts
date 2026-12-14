import { createHash } from "crypto";
import { constructURL, parseQueryStringToObject } from "@/utils/parser";
// SHIELD: the stored password is encrypted; it is opened here, where the connection is built, and nowhere else.
import { openDatabaseConfigPassword } from "@/lib/tenancy/db-config-password";
import { ClickHouseClient, createClient } from "@clickhouse/client";
import { DatabaseConfig } from "@prisma/client";
import { createPool, Pool } from "generic-pool";
import asaw from "@/utils/asaw";
import { connectionCacheKey } from "@/lib/tenancy/read-login-marker";

interface ClickHouseConnectionInfo {
	username: string;
	password: string;
	url: string;
	database: string;
	http_headers: Record<string, string>;
	request_timeout: number;
	clickhouse_settings: { cancel_http_readonly_queries_on_client_close: 1 };
}

/**
 * SHIELD: how long the client waits for one response. The library's default
 * is 30 seconds, shorter than the server-side limits our reads are given
 * (dashboard widgets 60 s, Cost of code 120 s), so a long read was cut off by
 * the client, logged only as "HTTP request error", and reported as a generic
 * failure. ClickHouse still stops each query at its own max_execution_time.
 */
export function clickhouseRequestTimeoutMs(env: Record<string, string | undefined> = process.env): number {
	return positiveInteger(env.CLICKHOUSE_REQUEST_TIMEOUT_MS, 150_000);
}

const getClickHouseFactoryOptions = (
	connectionObject: ClickHouseConnectionInfo
) => ({
	create: async (): Promise<ClickHouseClient> => {
		return new Promise(async (resolve) => {
			const client: ClickHouseClient = createClient(connectionObject);
			return resolve(client);
		});
	},
	destroy: (client: ClickHouseClient) => client.close(),
	validate: (client: ClickHouseClient): Promise<boolean> => {
		return new Promise(async (resolve, reject) => {
			const [err, result] = await asaw(client.ping());
			if (err || !result.success) {
				client.close();
				return reject(result.error?.toString() || "Unable to ping the db");
			}

			return resolve(true);
		});
	},
});

// SHIELD: one pool per database config, kept for the life of the process.
//
// This used to build a new pool for every query, each creating five clients
// up front (min: 5), pinging ClickHouse on every borrow, and never drained.
// Every query therefore left five HTTP clients and their sockets behind. Under
// a burst of background reads (the hourly AI inventory scan fans out about 25
// queries per tenant) production ran out of connections: acquires timed out,
// /login stopped answering its probes, and the rollout of 2026-09-29 took the
// site down until it was rolled back.
//
// Now a config's pool is created once and reused. It opens clients only when
// asked (min: 0), closes idle ones, queues rather than rejects a burst, and
// does not ping before every query: @clickhouse/client is HTTP, and a dead
// connection fails the query itself.

type PoolEntry = { fingerprint: string; pool: Pool<ClickHouseClient> };

const POOLS_KEY = Symbol.for("shield360.clickhousePools");
// Survives module reloads in development, so reloading does not leak pools either.
const pools: Map<string, PoolEntry> =
	((globalThis as Record<symbol, unknown>)[POOLS_KEY] as Map<string, PoolEntry>) ||
	((globalThis as Record<symbol, unknown>)[POOLS_KEY] = new Map<string, PoolEntry>());

function positiveInteger(value: string | undefined, fallback: number): number {
	const parsed = Number(value);
	return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

/** Changes whenever the connection settings do. Password rotations bump updatedAt; the secret itself is not digested. */
function configFingerprint(dbConfig: DatabaseConfig): string {
	const updatedAt = dbConfig.updatedAt instanceof Date ? dbConfig.updatedAt.toISOString() : String(dbConfig.updatedAt || "");
	return createHash("sha256")
		.update([dbConfig.host, dbConfig.port, dbConfig.database, dbConfig.username, dbConfig.query || "", updatedAt].map((v) => String(v ?? "")).join("\0"))
		.digest("hex");
}

function newPool(dbConfig: DatabaseConfig): Pool<ClickHouseClient> {
	const connectionObject: ClickHouseConnectionInfo = {
		username: dbConfig.username,
		password: openDatabaseConfigPassword(dbConfig.password),
		url: constructURL(dbConfig.host, dbConfig.port),
		database: dbConfig.database,
		http_headers: parseQueryStringToObject(dbConfig.query || ""),
		request_timeout: clickhouseRequestTimeoutMs(),
		// SHIELD: stop a read on the server once this client stops waiting for it
		// (request_timeout, or the route's abort signal). Sent with every request, so
		// it holds whatever profile the login has; it touches readonly queries only.
		clickhouse_settings: { cancel_http_readonly_queries_on_client_close: 1 },
	};

	return createPool(getClickHouseFactoryOptions(connectionObject), {
		max: positiveInteger(process.env.CLICKHOUSE_POOL_MAX, 20),
		min: 0,
		idleTimeoutMillis: 30000,
		evictionRunIntervalMillis: 15000,
		// A burst waits its turn instead of failing at once.
		maxWaitingClients: positiveInteger(process.env.CLICKHOUSE_POOL_MAX_WAITING, 500),
		testOnBorrow: false,
		acquireTimeoutMillis: positiveInteger(process.env.CLICKHOUSE_POOL_ACQUIRE_TIMEOUT_MS, 30000),
	});
}

/** The pool for a database config: the same one every time, until its connection settings change. */
export default function createClickhousePool(dbConfig: DatabaseConfig): Pool<ClickHouseClient> {
	// SHIELD: a tenant's read-write and SELECT-only logins share a config id
	// and must neither share clients nor evict each other.
	const key = connectionCacheKey(String(dbConfig.id || `${dbConfig.host}:${dbConfig.port}/${dbConfig.database}`), dbConfig);
	const fingerprint = configFingerprint(dbConfig);
	const cached = pools.get(key);
	if (cached && cached.fingerprint === fingerprint) return cached.pool;
	if (cached) {
		// Settings changed: stop lending the old pool's clients and close them once returned.
		pools.delete(key);
		void cached.pool.drain().then(() => cached.pool.clear()).catch(() => undefined);
	}
	const pool = newPool(dbConfig);
	pools.set(key, { fingerprint, pool });
	return pool;
}

/** For tests and shutdown: drain and forget every pool. */
export async function closeClickhousePools(): Promise<void> {
	const entries = Array.from(pools.values());
	pools.clear();
	await Promise.all(entries.map(({ pool }) => pool.drain().then(() => pool.clear()).catch(() => undefined)));
}
