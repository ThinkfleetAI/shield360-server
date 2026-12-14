// SHIELD: the ClickHouse servers the cloud edition provisions tenants on, and
// how to run a statement as their administrator.
//
// Two servers: the paid one (INIT_DB_*) and, for free (Personal)
// organisations, a smaller one (FREE_DB_*, deploy/k8s/*/clickhouse-free.yaml).
// Provisioning, upgrades and offboarding all resolve an administrator here, so
// they agree on which servers the platform owns. With no FREE_DB_PASSWORD
// there is no free server, and free tenants are provisioned on the paid one.
//
// The settings profiles, quotas and read logins every tenant login carries
// (clickhouse-guardrails.ts, read-credentials.ts) are applied on whichever of
// these servers the tenant lives on.

import { createClient } from "@clickhouse/client";

import type { ClickHouseAdminRunner } from "@/lib/tenancy/clickhouse-guardrails";

export type { ClickHouseAdminRunner };

export type ClickHouseAdminConnection = {
	host: string;
	port: string;
	username: string;
	password: string;
};

/** Which server a tenant lives on. */
export type TenantTier = "paid" | "free";

type Env = Record<string, string | undefined>;

/** The server named by INIT_DB_*, where paying tenants are provisioned. */
export function platformClickHouseAdmin(env: Env = process.env): ClickHouseAdminConnection {
	return {
		host: env.INIT_DB_HOST || "clickhouse",
		port: env.INIT_DB_PORT || "8123",
		username: env.INIT_DB_USERNAME || "default",
		password: env.INIT_DB_PASSWORD || "",
	};
}

/** The free-tier server named by FREE_DB_*, or null when none is configured. */
export function freeClickHouseAdmin(env: Env = process.env): ClickHouseAdminConnection | null {
	if (!env.FREE_DB_PASSWORD) return null;
	return {
		host: env.FREE_DB_HOST || "clickhouse-free",
		port: env.FREE_DB_PORT || "8123",
		username: env.FREE_DB_USERNAME || "default",
		password: env.FREE_DB_PASSWORD,
	};
}

/** Where a tenant of this tier is provisioned. Free falls back to paid when there is no free server. */
export function provisioningAdmin(tier: TenantTier, env: Env = process.env): { tier: TenantTier; admin: ClickHouseAdminConnection } {
	if (tier === "free") {
		const free = freeClickHouseAdmin(env);
		if (free) return { tier: "free", admin: free };
	}
	return { tier: "paid", admin: platformClickHouseAdmin(env) };
}

// SHIELD: the scheme says how to connect, not which server: a config saved
// as `https://h` and an administrator named `h` (or the reverse) are one
// server, as in database-target.ts.
const bareHost = (host: string) => String(host ?? "").trim().toLowerCase().replace(/^[a-z][a-z0-9+.-]*:\/\//, "").replace(/\/+$/, "");

/** Whether `host:port` is the server `a` administers. */
export const sameServer = (a: ClickHouseAdminConnection, host: string, port: string | number) =>
	bareHost(host) === bareHost(a.host) && String(port) === String(a.port);

/** Which of the platform's servers a config points at, or null for a customer's own ClickHouse. */
export function tierForHost(host: string, port: string | number, env: Env = process.env): TenantTier | null {
	if (!env.INIT_DB_PASSWORD) return null;
	if (sameServer(platformClickHouseAdmin(env), host, port)) return "paid";
	const free = freeClickHouseAdmin(env);
	if (free && sameServer(free, host, port)) return "free";
	return null;
}

/**
 * The administrator of the server a database config points at, or null when
 * the platform does not administer that server (a customer's own ClickHouse).
 * Matched on host and port exactly as provisioning writes them.
 */
export function adminConnectionForHost(
	host: string,
	port: string | number,
	env: Env = process.env
): ClickHouseAdminConnection | null {
	const tier = tierForHost(host, port, env);
	if (tier === "paid") return platformClickHouseAdmin(env);
	if (tier === "free") return freeClickHouseAdmin(env);
	return null;
}

/** Every server the platform administers, for work done on each (backfills). */
export function administeredServers(env: Env = process.env): ClickHouseAdminConnection[] {
	if (!env.INIT_DB_PASSWORD) return [];
	const free = freeClickHouseAdmin(env);
	return free ? [platformClickHouseAdmin(env), free] : [platformClickHouseAdmin(env)];
}

/** A stable key for grouping work by server. */
export function adminServerKey(connection: ClickHouseAdminConnection): string {
	return `${bareHost(connection.host)}:${connection.port}`;
}

/**
 * SHIELD: the administrator's HTTP(S) URL. A host given with its scheme keeps
 * it (`https://abc.clickhouse.cloud` and port 8443 for ClickHouse Cloud); a
 * bare host is plain HTTP inside the cluster, as before.
 */
export function adminURL(connection: ClickHouseAdminConnection): string {
	const host = String(connection.host).trim().replace(/\/+$/, "");
	const withScheme = /^https?:\/\//i.test(host) ? host : `http://${host}`;
	return connection.port ? `${withScheme}:${connection.port}` : withScheme;
}

type AdminClientOptions = {
	/** How long one statement may take. The library's 30 s default is too short for a data copy. */
	requestTimeoutMs?: number;
};

/** Run `work` with a statement runner on the server, closing the client after. */
export async function withClickHouseAdmin<T>(
	connection: ClickHouseAdminConnection,
	work: (run: ClickHouseAdminRunner) => Promise<T>,
	options: AdminClientOptions = {}
): Promise<T> {
	const client = createClient({
		url: adminURL(connection),
		username: connection.username,
		password: connection.password,
		...(options.requestTimeoutMs ? { request_timeout: options.requestTimeoutMs } : {}),
	});
	try {
		return await work(async (statement) => {
			await client.command({ query: statement });
		});
	} finally {
		await client.close();
	}
}

/**
 * SHIELD: one read as the server's administrator, for the server move and the
 * data copy (server-move.ts, tenant-data-copy.ts). Values go in as query
 * parameters, never into the SQL.
 */
export async function queryClickHouseAdmin<T>(
	connection: ClickHouseAdminConnection,
	query: string,
	params: Record<string, unknown> = {}
): Promise<T[]> {
	const client = createClient({
		url: adminURL(connection),
		username: connection.username,
		password: connection.password,
	});
	try {
		const result = await client.query({ query, query_params: params, format: "JSONEachRow" });
		return (await result.json()) as T[];
	} finally {
		await client.close();
	}
}
