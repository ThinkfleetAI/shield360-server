import { AGENT_TOOL_CALLS_TABLE } from "@/lib/platform/agent-gateway/table-details";
import migrationHelper from "./migration-helper";

const MIGRATION_ID = "add-agent-tool-calls-redactions";

/** How many sensitive values the gateway redacted from a result before an agent saw it. */
export default async function AddAgentToolCallsRedactionsMigration(databaseConfigId?: string) {
	return migrationHelper({
		clickhouseMigrationId: MIGRATION_ID,
		databaseConfigId,
		queries: [`ALTER TABLE ${AGENT_TOOL_CALLS_TABLE} ADD COLUMN IF NOT EXISTS redactions UInt32 DEFAULT 0;`],
	});
}
