import migrationHelper from "./migration-helper";
import { COLLECTOR_SCHEMA, createTableQuery } from "@/lib/platform/collector/schema";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";

const MIGRATION_ID = "create-ai-interactions-table";

/**
 * SHIELD: interaction records — every prompt a person submitted to an AI
 * site, from the browser extension. Its shape lives with the collector
 * tables, whose ingest writes it; the collector migration has already run on
 * existing deployments, so the table is created here. Additive only.
 */
export default async function CreateAiInteractionsTableMigration(databaseConfigId?: string) {
	const schema = COLLECTOR_SCHEMA.find((s) => s.table === COLLECTOR_TABLES.aiInteractions);
	if (!schema) throw new Error("The AI interactions table has no schema.");
	return migrationHelper({
		clickhouseMigrationId: MIGRATION_ID,
		databaseConfigId,
		queries: [createTableQuery(schema)],
	});
}
