import migrationHelper from "./migration-helper";
import { RASP_COMPONENTS_SCHEMA, RASP_EVENTS_SCHEMA, createTableQuery } from "@/lib/platform/collector/schema";

const MIGRATION_ID = "create-rasp-tables";

/**
 * SHIELD: runtime protection (RASP) — the attacks apps' SDKs saw at their
 * sinks and the packages each app runs. Their shape lives with the collector
 * tables, whose ingest writes them; the collector migration has already run
 * on existing deployments, so the tables are created here. Additive only.
 */
export default async function CreateRaspTablesMigration(databaseConfigId?: string) {
	return migrationHelper({
		clickhouseMigrationId: MIGRATION_ID,
		databaseConfigId,
		queries: [createTableQuery(RASP_EVENTS_SCHEMA), createTableQuery(RASP_COMPONENTS_SCHEMA)],
	});
}
