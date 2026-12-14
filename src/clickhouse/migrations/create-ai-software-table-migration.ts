import migrationHelper from "./migration-helper";
import { AI_SOFTWARE_SCHEMA, createTableQuery } from "@/lib/platform/collector/schema";

const MIGRATION_ID = "create-ai-software-table";

/**
 * SHIELD: AI software inventory — the AI apps, local model runtimes, editor
 * AI extensions and MCP servers each collector finds on its machine. Its shape
 * lives with the collector tables, whose ingest writes it; the collector
 * migration has already run on existing deployments, so the table is created
 * here. Additive only; rows expire after AI_SOFTWARE_SCHEMA.ttl.days.
 */
export default async function CreateAiSoftwareTableMigration(databaseConfigId?: string) {
	return migrationHelper({
		clickhouseMigrationId: MIGRATION_ID,
		databaseConfigId,
		queries: [createTableQuery(AI_SOFTWARE_SCHEMA)],
	});
}
