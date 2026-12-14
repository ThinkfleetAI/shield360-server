import migrationHelper from "./migration-helper";
import { COLLECTOR_SCHEMA, createTableQuery } from "@/lib/platform/collector/schema";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";

const MIGRATION_ID = "create-guard-events-table";

/**
 * What guards stopped or removed before it reached a model, from coding
 * agents and SDK apps. Its shape lives with the collector tables, whose ingest
 * writes it; the collector migration has already run on existing deployments,
 * so the table is created here.
 */
export default async function CreateGuardEventsTableMigration(databaseConfigId?: string) {
	const schema = COLLECTOR_SCHEMA.find((s) => s.table === COLLECTOR_TABLES.guardEvents);
	if (!schema) throw new Error("The guard events table has no schema.");
	return migrationHelper({
		clickhouseMigrationId: MIGRATION_ID,
		databaseConfigId,
		queries: [createTableQuery(schema)],
	});
}
