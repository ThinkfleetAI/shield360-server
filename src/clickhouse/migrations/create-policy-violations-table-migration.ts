import migrationHelper from "./migration-helper";
import { COLLECTOR_SCHEMA, createTableQuery } from "@/lib/platform/collector/schema";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";

const MIGRATION_ID = "create-policy-violations-table";

/**
 * SHIELD: sequence-policy violations from coding-agent hooks, the MCP gateway
 * and the after-the-fact scan. Its shape lives with the collector tables,
 * whose ingest writes it.
 */
export default async function CreatePolicyViolationsTableMigration(databaseConfigId?: string) {
	const schema = COLLECTOR_SCHEMA.find((s) => s.table === COLLECTOR_TABLES.policyViolations);
	if (!schema) throw new Error("The policy violations table has no schema.");
	return migrationHelper({
		clickhouseMigrationId: MIGRATION_ID,
		databaseConfigId,
		queries: [createTableQuery(schema)],
	});
}
