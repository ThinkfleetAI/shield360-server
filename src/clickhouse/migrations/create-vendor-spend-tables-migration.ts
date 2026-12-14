import { LEGACY_VENDOR_COSTS_TABLE as VENDOR_COSTS_TABLE, VENDOR_SEATS_TABLE } from "@/lib/platform/spend/table-details";
import migrationHelper from "./migration-helper";

const MIGRATION_ID = "create-vendor-spend-tables";

/**
 * AI spend as the vendors bill it — OpenAI, Anthropic, GitHub Copilot, Cursor,
 * ChatGPT Enterprise, Azure OpenAI, AWS Bedrock — beside Shield360's own
 * estimate from observed usage, so the two can be reconciled; and each
 * vendor's seat roster, so seats nobody uses show up.
 *
 * Rows carry their tenant first in the sort key, as collector and directory
 * rows do. A sync replaces its connector's rows for the days it re-reads.
 */
export default async function CreateVendorSpendTablesMigration(databaseConfigId?: string) {
	const queries = [
		`
		CREATE TABLE IF NOT EXISTS ${VENDOR_COSTS_TABLE} (
			database_config_id LowCardinality(String),
			connector_id LowCardinality(String),
			source LowCardinality(String),
			day Date,
			product LowCardinality(String),
			project String DEFAULT '',
			item String DEFAULT '',
			user String DEFAULT '',
			amount Float64,
			currency LowCardinality(String) DEFAULT 'USD',
			quantity Float64 DEFAULT 0,
			unit LowCardinality(String) DEFAULT '',
			synced_at DateTime64(3) DEFAULT now64(3)
		) ENGINE = ReplacingMergeTree(synced_at)
		PARTITION BY toYYYYMM(day)
		ORDER BY (database_config_id, connector_id, day, product, project, item, user);
		`,
		`
		CREATE TABLE IF NOT EXISTS ${VENDOR_SEATS_TABLE} (
			database_config_id LowCardinality(String),
			connector_id LowCardinality(String),
			source LowCardinality(String),
			product LowCardinality(String),
			user String,
			display_name String DEFAULT '',
			plan String DEFAULT '',
			monthly_cost Float64 DEFAULT 0,
			currency LowCardinality(String) DEFAULT 'USD',
			assigned_at Nullable(DateTime64(3)),
			last_active_at Nullable(DateTime64(3)),
			synced_at DateTime64(3) DEFAULT now64(3)
		) ENGINE = ReplacingMergeTree(synced_at)
		ORDER BY (database_config_id, connector_id, user);
		`,
	];
	return migrationHelper({ clickhouseMigrationId: MIGRATION_ID, databaseConfigId, queries });
}
