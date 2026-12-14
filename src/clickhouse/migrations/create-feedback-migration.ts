import migrationHelper from "./migration-helper";
import { FEEDBACK_TABLE } from "@/lib/platform/feedback/model";

const MIGRATION_ID = "create-feedback-table";

/**
 * SHIELD: user feedback — ratings an application's users gave its AI
 * responses (POST /api/feedback), one row per rating, beside the evaluations.
 * A rating sent again with the same feedback id replaces the earlier one
 * (ReplacingMergeTree, one partition so a
 * replacement always meets the row it replaces; reads use FINAL). The tenant leads the sort key, as in
 * the collector tables. Rows age out after 400 days; the comment, an end
 * user's free text, is cleared after 90 (data minimisation: stored content
 * ages out).
 */
export default async function CreateFeedbackMigration(databaseConfigId?: string) {
	return migrationHelper({
		clickhouseMigrationId: MIGRATION_ID,
		databaseConfigId,
		queries: [
			`CREATE TABLE IF NOT EXISTS ${FEEDBACK_TABLE} (
				database_config_id LowCardinality(String),
				feedback_id String,
				trace_id String,
				span_id String,
				created_at DateTime64(3),
				score Float32,
				scale LowCardinality(String),
				normalised Float32,
				comment String TTL toDateTime(created_at) + INTERVAL 90 DAY,
				comment_withheld UInt8,
				user_hash String,
				tenant_hash String,
				service_name LowCardinality(String),
				service_version String,
				metadata Map(LowCardinality(String), String)
			) ENGINE = ReplacingMergeTree(created_at)
			ORDER BY (database_config_id, trace_id, feedback_id)
			TTL toDateTime(created_at) + INTERVAL 400 DAY`,
		],
	});
}
