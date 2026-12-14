import { AI_CODE_TABLE_QUERIES } from "@/lib/platform/ai-code/tables";
import migrationHelper from "./migration-helper";

// The AI code rework tables: where agent-written lines were seen, which later
// commits changed them, cost patterns in added code, and the project's cost
// assumptions. See lib/platform/ai-code/tables.ts.

export default async function CreateAiCodeTablesMigration(databaseConfigId?: string) {
	return await migrationHelper({
		clickhouseMigrationId: "create-ai-code-tables",
		databaseConfigId,
		queries: AI_CODE_TABLE_QUERIES,
	});
}
