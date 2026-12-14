import migrationHelper from "./migration-helper";
import { RASP_EVENTS_SCHEMA } from "@/lib/platform/collector/schema";

const MIGRATION_ID = "add-rasp-event-targets";

/**
 * SHIELD: RASP allow-list targets — RASP events keep the masked destination
 * of an allow-list rule (sdk/rasp/README.md "Allow-list targets") and a SQL
 * finding's dialect. Rows written before read empty. Safe on tables created
 * before or after the columns existed: ADD COLUMN IF NOT EXISTS.
 */
export function raspEventTargetsQueries(): string[] {
	const events = RASP_EVENTS_SCHEMA.table;
	return [
		`ALTER TABLE ${events} ADD COLUMN IF NOT EXISTS target String DEFAULT '' AFTER snippet_expires_at`,
		`ALTER TABLE ${events} ADD COLUMN IF NOT EXISTS sql_dialect LowCardinality(String) DEFAULT '' AFTER target`,
	];
}

export default async function AddRaspEventTargetsMigration(databaseConfigId?: string) {
	return migrationHelper({
		clickhouseMigrationId: MIGRATION_ID,
		databaseConfigId,
		queries: raspEventTargetsQueries(),
	});
}
