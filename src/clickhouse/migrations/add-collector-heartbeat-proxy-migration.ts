import migrationHelper from "./migration-helper";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";

const MIGRATION_ID = "add-collector-heartbeat-proxy";

/**
 * SHIELD: the AI proxy reports its status in the collector heartbeat (mode
 * "proxy"): the policy version it enforces and when it fetched it, whether
 * it listens locally or for other machines, its upstream names and what it
 * inspected and blocked since it started. Added to tables made before these
 * columns existed.
 */
export default async function AddCollectorHeartbeatProxyMigration(databaseConfigId?: string) {
	const table = COLLECTOR_TABLES.heartbeats;
	return migrationHelper({
		clickhouseMigrationId: MIGRATION_ID,
		databaseConfigId,
		queries: [
			`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS policy_version LowCardinality(String) DEFAULT '' AFTER fingerprint_keys`,
			`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS policy_fetched_at DateTime64(3) DEFAULT toDateTime64(0, 3) AFTER policy_version`,
			`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS listen_mode LowCardinality(String) DEFAULT '' AFTER policy_fetched_at`,
			`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS upstreams String DEFAULT '' AFTER listen_mode`,
			`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS inspected UInt64 DEFAULT 0 AFTER upstreams`,
			`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS blocked UInt64 DEFAULT 0 AFTER inspected`,
		],
	});
}
