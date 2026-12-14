import migrationHelper from "./migration-helper";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";

const MIGRATION_ID = "add-rasp-behavior-columns";

/**
 * SHIELD: behavior profiles — runtime protection events of `novel_behavior`
 * keep the SDK's masked shape (≤ 200 characters, never an argument or a
 * value) and the profile version it was judged against
 * (sdk/rasp/README.md "Behavior profiles"). Rows written before read empty.
 */
export function raspBehaviorColumnQueries(): string[] {
	const t = COLLECTOR_TABLES.raspEvents;
	return [
		`ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS behavior_shape String DEFAULT ''`,
		`ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS profile_version LowCardinality(String) DEFAULT ''`,
	];
}

export default async function AddRaspBehaviorColumnsMigration(databaseConfigId?: string) {
	return migrationHelper({ clickhouseMigrationId: MIGRATION_ID, databaseConfigId, queries: raspBehaviorColumnQueries() });
}
