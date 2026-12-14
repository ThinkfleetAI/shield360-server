import migrationHelper from "./migration-helper";
import { COLLECTOR_SCHEMA, createTableQuery } from "@/lib/platform/collector/schema";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";

const MIGRATION_ID = "create-ai-security-events-table";

/**
 * SHIELD: AI app security — what the SDKs' AI security checks found, per app.
 * Its shape lives with the collector tables, whose ingest writes it.
 */
export default async function CreateAiSecurityEventsTableMigration(databaseConfigId?: string) {
	const schema = COLLECTOR_SCHEMA.find((s) => s.table === COLLECTOR_TABLES.aiSecurityEvents);
	if (!schema) throw new Error("The AI security events table has no schema.");
	return migrationHelper({
		clickhouseMigrationId: MIGRATION_ID,
		databaseConfigId,
		queries: [createTableQuery(schema)],
	});
}
