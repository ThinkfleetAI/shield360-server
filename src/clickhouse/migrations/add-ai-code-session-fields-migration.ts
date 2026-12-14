import { AI_CODE_PROVENANCE_TABLE, AI_CODE_REWORK_TABLE } from "@/lib/platform/ai-code/tables";
import migrationHelper from "./migration-helper";

// The scorecard cuts rework by model and by permission mode as well as by
// vendor. Both come from the session the line was written in, so the ledger
// carries them per line, and a rework row carries the set for the lines it
// changed. Fresh installs get the columns from the CREATE; this adds them to
// tables created before the scorecard existed.

export default async function AddAiCodeSessionFieldsMigration(databaseConfigId?: string) {
	return await migrationHelper({
		clickhouseMigrationId: "add-ai-code-session-fields",
		databaseConfigId,
		queries: [
			`ALTER TABLE ${AI_CODE_PROVENANCE_TABLE} ADD COLUMN IF NOT EXISTS model LowCardinality(String) DEFAULT ''`,
			`ALTER TABLE ${AI_CODE_PROVENANCE_TABLE} ADD COLUMN IF NOT EXISTS permission_mode LowCardinality(String) DEFAULT ''`,
			`ALTER TABLE ${AI_CODE_REWORK_TABLE} ADD COLUMN IF NOT EXISTS ai_models Array(String) DEFAULT []`,
			`ALTER TABLE ${AI_CODE_REWORK_TABLE} ADD COLUMN IF NOT EXISTS ai_permission_modes Array(String) DEFAULT []`,
		],
	});
}
