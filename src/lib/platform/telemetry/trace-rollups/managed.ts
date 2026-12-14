// SHIELD: which ClickHouse databases the platform manages — a tenant database
// it provisioned, or its own bundled database — as opposed to a customer's own
// ClickHouse. Only managed databases get the span rollup views, the backfill,
// and inserts that carry materialized_views_ignore_errors (their servers are
// ones the platform runs, of a version known to have the setting).
//
// Kept apart from install.ts so the ingest write path can ask without loading
// the session stack.

import prisma from "@/lib/prisma";
import { tenantDatabaseName, tenantUserName } from "@/lib/tenancy/provision-names";
import { adminConnectionForHost } from "@/lib/tenancy/clickhouse-admin";

type Env = Record<string, string | undefined>;

export type ManagedConfig = { id: string; projectId?: string | null; host: string; port: string | number; database: string; username: string };

/**
 * "tenant" for a database the platform provisioned, "platform" for its own
 * bundled database, null for a customer's own ClickHouse.
 */
export function platformManagedKind(config: ManagedConfig, env: Env = process.env): "tenant" | "platform" | null {
	if (!adminConnectionForHost(config.host, config.port, env)) return null;
	if (config.projectId && config.database === tenantDatabaseName(config.projectId) && config.username === tenantUserName(config.projectId)) {
		return "tenant";
	}
	if (env.INIT_DB_DATABASE && config.database === env.INIT_DB_DATABASE) return "platform";
	return null;
}

const ignoreCache = new Map<string, { at: number; value: boolean }>();
const IGNORE_CACHE_MS = 5 * 60_000;

/**
 * Whether the platform's writes into this database carry
 * materialized_views_ignore_errors=1: only on databases the platform manages.
 * A customer's own ClickHouse gets the insert exactly as before. Cached;
 * never throws.
 */
export async function insertsIgnoreViewErrors(databaseConfigId: string, now = Date.now()): Promise<boolean> {
	const hit = ignoreCache.get(databaseConfigId);
	if (hit && now - hit.at < IGNORE_CACHE_MS) return hit.value;
	let value = false;
	try {
		const config = await prisma.databaseConfig.findUnique({
			where: { id: databaseConfigId },
			select: { id: true, projectId: true, host: true, port: true, database: true, username: true },
		});
		value = !!config && platformManagedKind(config as ManagedConfig) !== null;
	} catch {
		value = false;
	}
	ignoreCache.set(databaseConfigId, { at: now, value });
	return value;
}
