import migrationHelper from "./migration-helper";
import { SERIES_DDL, TEMPLATES_DDL } from "@/lib/behavior/schema";

const MIGRATION_ID = "create-behavior-tables";

/**
 * SHIELD: behavior engine — the compact 10-minute series baselines are
 * computed from, and the masked log templates each app has produced
 * (lib/behavior/schema.ts). Metadata only: nothing existing is read.
 */
export default async function CreateBehaviorTablesMigration(databaseConfigId?: string) {
	return migrationHelper({
		clickhouseMigrationId: MIGRATION_ID,
		databaseConfigId,
		queries: [SERIES_DDL, TEMPLATES_DDL],
	});
}
