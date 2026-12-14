import { AI_CODE_SETTINGS_TABLE } from "@/lib/platform/ai-code/tables";
import migrationHelper from "./migration-helper";

// SHIELD: net value of AI code — minutes a person would have needed to write
// one agent-written line. Null until someone sets it, so the page asks for
// it rather than assuming a number.

export default async function AddAiCodeWrittenLineMinutesMigration(databaseConfigId?: string) {
	return await migrationHelper({
		clickhouseMigrationId: "add-ai-code-written-line-minutes",
		databaseConfigId,
		queries: [`ALTER TABLE ${AI_CODE_SETTINGS_TABLE} ADD COLUMN IF NOT EXISTS minutes_per_written_line Nullable(Float32) AFTER pr_checks`],
	});
}
