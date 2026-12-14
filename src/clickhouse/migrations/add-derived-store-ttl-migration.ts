import migrationHelper from "./migration-helper";
import {
	SHIELD360_CHAT_CONVERSATION_TABLE,
	SHIELD360_CHAT_MESSAGE_TABLE,
	SHIELD360_TRACE_ANALYSIS_TABLE,
} from "@/lib/platform/chat/table-details";
import {
	SHIELD360_OPENGROUND_PROVIDERS_TABLE_NAME,
	SHIELD360_OPENGROUND_TABLE_NAME,
} from "@/lib/platform/openground/table-details";
import {
	CHAT_RETENTION_DAYS,
	OPENGROUND_RETENTION_DAYS,
	TRACE_ANALYSIS_RETENTION_DAYS,
} from "@/lib/platform/retention/periods";

const MIGRATION_ID = "add-derived-store-ttl-v1";

/**
 * TTLs for the stores Shield360 derives from telemetry or from people's own
 * use, which until now kept rows for ever: Rex chat history, saved trace
 * analyses and Openground runs. Periods are in lib/platform/retention/periods.ts.
 *
 * MODIFY TTL replaces any TTL the table had, so running a statement again is
 * harmless; the migration id makes it run once per database. Existing rows
 * older than the period are removed when ClickHouse materialises the TTL.
 * Records under legal hold are copies in their own table, which has no TTL.
 */
export const DERIVED_STORE_TTL_QUERIES = [
	`ALTER TABLE ${SHIELD360_CHAT_MESSAGE_TABLE} MODIFY TTL created_at + INTERVAL ${CHAT_RETENTION_DAYS} DAY`,
	// A conversation lives while it is used; its old messages still age out.
	`ALTER TABLE ${SHIELD360_CHAT_CONVERSATION_TABLE} MODIFY TTL updated_at + INTERVAL ${CHAT_RETENTION_DAYS} DAY`,
	`ALTER TABLE ${SHIELD360_TRACE_ANALYSIS_TABLE} MODIFY TTL created_at + INTERVAL ${TRACE_ANALYSIS_RETENTION_DAYS} DAY`,
	`ALTER TABLE ${SHIELD360_OPENGROUND_TABLE_NAME} MODIFY TTL created_at + INTERVAL ${OPENGROUND_RETENTION_DAYS} DAY`,
	`ALTER TABLE ${SHIELD360_OPENGROUND_PROVIDERS_TABLE_NAME} MODIFY TTL created_at + INTERVAL ${OPENGROUND_RETENTION_DAYS} DAY`,
];

export default async function AddDerivedStoreTTLMigration(databaseConfigId?: string) {
	return migrationHelper({
		clickhouseMigrationId: MIGRATION_ID,
		databaseConfigId,
		queries: DERIVED_STORE_TTL_QUERIES,
	});
}
