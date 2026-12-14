import migrationHelper from "./migration-helper";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";

const MIGRATION_ID = "add-rasp-evidence-columns";

/**
 * SHIELD: attack evidence — runtime protection events keep the attacker's
 * input and the operation it reached (masked, at most 2 KB and 4 KB, only
 * where the app sends snippets and the environment stores content), emptied
 * at the row's snippet_expires_at like the snippet, and the app's code
 * location (`path:line`, never content) (sdk/rasp/README.md "Attack
 * evidence"). Rows written before read empty.
 */
export function raspEvidenceColumnQueries(): string[] {
	const t = COLLECTOR_TABLES.raspEvents;
	return [
		`ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS payload String DEFAULT '' TTL snippet_expires_at`,
		`ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS operation String DEFAULT '' TTL snippet_expires_at`,
		`ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS location String DEFAULT ''`,
	];
}

export default async function AddRaspEvidenceColumnsMigration(databaseConfigId?: string) {
	return migrationHelper({ clickhouseMigrationId: MIGRATION_ID, databaseConfigId, queries: raspEvidenceColumnQueries() });
}
