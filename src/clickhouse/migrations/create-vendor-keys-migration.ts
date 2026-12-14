import migrationHelper from "./migration-helper";
import { LEGACY_VENDOR_COSTS_TABLE as VENDOR_COSTS_TABLE, VENDOR_KEYS_TABLE } from "@/lib/platform/spend/table-details";

const MIGRATION_ID = "create-vendor-keys";

/**
 * API keys as each vendor lists them, and the key each cost belongs to.
 *
 * This is what lets a bill be attributed without changing an app: the vendor
 * says which key spent the money, the key's redacted hint is matched against
 * the keys the collector saw in use on each machine, and the spend lands on a
 * person and an app. The hint is the vendor's own masked form, never a key.
 */
export default async function CreateVendorKeysMigration(databaseConfigId?: string) {
	return migrationHelper({
		clickhouseMigrationId: MIGRATION_ID,
		databaseConfigId,
		queries: [
			`ALTER TABLE ${VENDOR_COSTS_TABLE} ADD COLUMN IF NOT EXISTS key_id String DEFAULT '' AFTER user`,
			`CREATE TABLE IF NOT EXISTS ${VENDOR_KEYS_TABLE} (
				database_config_id LowCardinality(String),
				connector_id LowCardinality(String),
				source LowCardinality(String),
				product LowCardinality(String),
				key_id String,
				name String DEFAULT '',
				hint String DEFAULT '',
				owner_email String DEFAULT '',
				owner_name String DEFAULT '',
				project String DEFAULT '',
				status LowCardinality(String) DEFAULT '',
				created_at Nullable(DateTime64(3)),
				last_used_at Nullable(DateTime64(3)),
				synced_at DateTime64(3) DEFAULT now64(3)
			) ENGINE = ReplacingMergeTree(synced_at)
			ORDER BY (database_config_id, connector_id, key_id)`,
		],
	});
}
