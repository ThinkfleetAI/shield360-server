import migrationHelper from "./migration-helper";
import { LEGAL_HOLD_RECORDS_TABLE } from "@/lib/platform/collector/tables";

const MIGRATION_ID = "create-legal-hold-records";

/**
 * Copies of records under legal hold, taken from the collector and guard
 * tables while a hold is active. Each is the whole row as JSON, so nothing is
 * lost whatever its table looked like, and none expires: a copy is removed
 * only when its hold is released. The tenant leads the sort key, as in every
 * collector table; the row's hash makes copying the same row twice harmless.
 */
export default async function CreateLegalHoldRecordsMigration(databaseConfigId?: string) {
	return migrationHelper({
		clickhouseMigrationId: MIGRATION_ID,
		databaseConfigId,
		queries: [
			`CREATE TABLE IF NOT EXISTS ${LEGAL_HOLD_RECORDS_TABLE} (
				database_config_id LowCardinality(String),
				hold_id String,
				source LowCardinality(String),
				occurred_at DateTime64(3),
				user_name String,
				host_name LowCardinality(String),
				record String,
				record_hash UInt64,
				preserved_at DateTime DEFAULT now()
			) ENGINE = ReplacingMergeTree(preserved_at)
			PARTITION BY toYYYYMM(occurred_at)
			ORDER BY (database_config_id, hold_id, source, record_hash)`,
		],
	});
}
