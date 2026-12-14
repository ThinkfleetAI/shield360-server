import { isCloudEdition } from "@/lib/edition";
import { sameServer, tierForHost } from "@/lib/tenancy/clickhouse-admin";

// SHIELD: four-pillar billing (OWNER 2026-11-18) — "We should only use our
// own ClickHouse to keep things easy." In Shield360 Cloud (the cloud edition,
// where the platform runs the data store: lib/access/platform-admin.ts
// managedDataStore) every database config points at a Shield360-managed
// ClickHouse server (lib/tenancy/clickhouse-admin.ts tierForHost). A config
// that points anywhere else ("bring your own ClickHouse") is refused when it is
// created, or when an edit points it somewhere new.
//
// An environment made before that rule on a customer's own ClickHouse keeps
// working: ingest and reads go on as before, an edit that leaves it on the same
// server (a new password, a rename) is allowed, its admins see a notice, and
// its usage is billed like any other environment's (no special meters).
//
// Self-hosted (OSS and enterprise editions) always uses its own database and is
// not affected: nothing here refuses or flags anything outside the cloud.
//
// Pure: no database, no session (scripts/billing/list-byo-environments.js loads it).

type Env = Record<string, string | undefined>;

export type ClickHouseTarget = { host: string; port: string | number };

/** Whether this deployment keeps telemetry only in Shield360-managed ClickHouse (Shield360 Cloud). */
export function managedClickHouseOnly(env?: Env): boolean {
	// The same rule as managedDataStore() (the cloud edition); `env` is for scripts and tests.
	return env ? env.SHIELD360_EDITION === "cloud" : isCloudEdition();
}

/** Whether any Shield360-managed server is configured, so a host can be classified at all. */
export function canClassifyHosts(env?: Env): boolean {
	return Boolean((env ?? process.env).INIT_DB_PASSWORD);
}

/** Whether `host:port` is one of Shield360's managed ClickHouse servers. */
export function isShield360ManagedHost(host: string, port: string | number, env?: Env): boolean {
	return tierForHost(host, port, env ?? process.env) !== null;
}

const sameTarget = (a: ClickHouseTarget, b: ClickHouseTarget) => sameServer({ host: a.host, port: String(a.port), username: "", password: "" }, b.host, b.port);

/**
 * Whether a config may not point at `target`. Outside the cloud: never refused.
 * `existing` is the config being edited, if any: an edit that keeps a grandfathered
 * environment on the server it already uses is allowed, so it keeps working.
 */
export function byoClickHouseRefused(target: ClickHouseTarget, existing: ClickHouseTarget | null | undefined, env?: Env): boolean {
	if (!managedClickHouseOnly(env)) return false;
	if (isShield360ManagedHost(target.host, target.port, env)) return false;
	if (existing && sameTarget(existing, target)) return false;
	return true;
}

/**
 * The configs that are on a customer's own ClickHouse, for the notice and the
 * owner's check. Empty outside the cloud, and when no managed server is
 * configured (nothing can be classified, so nothing is flagged).
 */
export function byoConfigs<T extends ClickHouseTarget>(configs: readonly T[], env?: Env): T[] {
	if (!managedClickHouseOnly(env) || !canClassifyHosts(env)) return [];
	return configs.filter((config) => !isShield360ManagedHost(config.host, config.port, env));
}
