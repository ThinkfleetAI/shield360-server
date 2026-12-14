import migrationHelper from "./migration-helper";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";

const MIGRATION_ID = "add-guard-events-file";

/**
 * SHIELD: file uploads — what the browser extension decided about a file
 * uploaded to an AI site: the file's type (its extension), its size as a
 * bucket, and whether its text could be checked. Never its name or content.
 * Added to tables made before these columns existed.
 */
export default async function AddGuardEventsFileMigration(databaseConfigId?: string) {
	const table = COLLECTOR_TABLES.guardEvents;
	return migrationHelper({
		clickhouseMigrationId: MIGRATION_ID,
		databaseConfigId,
		queries: [
			`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS file_type LowCardinality(String) DEFAULT '' AFTER override_reason`,
			`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS file_size LowCardinality(String) DEFAULT '' AFTER file_type`,
			`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS file_inspection LowCardinality(String) DEFAULT '' AFTER file_size`,
		],
	});
}
