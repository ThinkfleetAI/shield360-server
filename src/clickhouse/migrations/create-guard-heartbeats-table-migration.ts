import migrationHelper from "./migration-helper";
import { COLLECTOR_SCHEMA, createTableQuery } from "@/lib/platform/collector/schema";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";

const MIGRATION_ID = "create-guard-heartbeats-table";

/**
 * SHIELD: guard heartbeats — which guards an app's SDK runs, in which mode.
 * Its shape lives with the collector tables, whose ingest writes it.
 */
export default async function CreateGuardHeartbeatsTableMigration(databaseConfigId?: string) {
	const schema = COLLECTOR_SCHEMA.find((s) => s.table === COLLECTOR_TABLES.guardHeartbeats);
	if (!schema) throw new Error("The guard heartbeats table has no schema.");
	return migrationHelper({
		clickhouseMigrationId: MIGRATION_ID,
		databaseConfigId,
		queries: [createTableQuery(schema)],
	});
}
