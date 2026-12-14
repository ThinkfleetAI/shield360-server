import migrationHelper from "./migration-helper";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";

const MIGRATION_ID = "add-guard-events-findings";

/**
 * What a reviewer may see of each value a guard found — masked, and
 * fingerprinted with the organisation's key — and the file or command that
 * was stopped. Added to tables made before these columns existed.
 */
export default async function AddGuardEventsFindingsMigration(databaseConfigId?: string) {
	const table = COLLECTOR_TABLES.guardEvents;
	return migrationHelper({
		clickhouseMigrationId: MIGRATION_ID,
		databaseConfigId,
		queries: [
			`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS findings String DEFAULT '' AFTER model`,
			`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS fingerprints String DEFAULT '' AFTER findings`,
			`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS subject String DEFAULT '' AFTER fingerprints`,
		],
	});
}
