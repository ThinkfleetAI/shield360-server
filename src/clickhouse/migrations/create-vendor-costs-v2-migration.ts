import migrationHelper from "./migration-helper";
import { LEGACY_VENDOR_COSTS_TABLE, VENDOR_COSTS_TABLE } from "@/lib/platform/spend/table-details";

const MIGRATION_ID = "create-vendor-costs-v2";

/**
 * SHIELD: vendor costs keyed by API key as well.
 *
 * The first table's sort key — the key a ReplacingMergeTree deduplicates on —
 * left out `key_id`, which was added later. A cost split between several keys
 * therefore collapsed into one row, and merges kept whichever was written
 * last. On Anthropic, whose cost report has a line per model for input,
 * output, cache reads and cache writes, that kept about 2% of the bill.
 *
 * ClickHouse cannot add an existing column to a sort key, so this is a new
 * table. The old rows are copied across so nothing disappears before the
 * connectors re-import their history (a Prisma migration of the same change
 * sets each one to backfill); the re-import then replaces them, since a sync
 * deletes the days it re-reads.
 */
export default async function CreateVendorCostsV2Migration(databaseConfigId?: string) {
	return migrationHelper({
		clickhouseMigrationId: MIGRATION_ID,
		databaseConfigId,
		queries: [
			`CREATE TABLE IF NOT EXISTS ${VENDOR_COSTS_TABLE} (
				database_config_id LowCardinality(String),
				connector_id LowCardinality(String),
				source LowCardinality(String),
				day Date,
				product LowCardinality(String),
				project String DEFAULT '',
				item String DEFAULT '',
				user String DEFAULT '',
				key_id String DEFAULT '',
				amount Float64,
				currency LowCardinality(String) DEFAULT 'USD',
				quantity Float64 DEFAULT 0,
				unit LowCardinality(String) DEFAULT '',
				synced_at DateTime64(3) DEFAULT now64(3)
			) ENGINE = ReplacingMergeTree(synced_at)
			PARTITION BY toYYYYMM(day)
			ORDER BY (database_config_id, connector_id, day, product, project, item, user, key_id, currency)`,
			`INSERT INTO ${VENDOR_COSTS_TABLE}
				(database_config_id, connector_id, source, day, product, project, item, user, key_id, amount, currency, quantity, unit, synced_at)
			SELECT database_config_id, connector_id, source, day, product, project, item, user, key_id, amount, currency, quantity, unit, synced_at
			FROM ${LEGACY_VENDOR_COSTS_TABLE} FINAL`,
		],
	});
}
