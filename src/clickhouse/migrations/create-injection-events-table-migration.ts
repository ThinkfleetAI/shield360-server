import migrationHelper from "./migration-helper";
import { COLLECTOR_SCHEMA, createTableQuery } from "@/lib/platform/collector/schema";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";

const MIGRATION_ID = "create-injection-events-table";

/**
 * SHIELD: prompt injection found by coding-agent hooks and the MCP gateway.
 * Its shape lives with the collector tables, whose ingest writes it.
 */
export default async function CreateInjectionEventsTableMigration(databaseConfigId?: string) {
	const schema = COLLECTOR_SCHEMA.find((s) => s.table === COLLECTOR_TABLES.injectionEvents);
	if (!schema) throw new Error("The injection events table has no schema.");
	return migrationHelper({
		clickhouseMigrationId: MIGRATION_ID,
		databaseConfigId,
		queries: [createTableQuery(schema)],
	});
}
