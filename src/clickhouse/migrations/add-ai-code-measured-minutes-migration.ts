import { AI_CODE_REWORK_TABLE } from "@/lib/platform/ai-code/tables";
import migrationHelper from "./migration-helper";

// Rework effort measured from the collector's application activity, beside
// the per-line estimate: minutes the author had an editor or terminal in
// front between their previous commit and this one, shared across the
// commit's rework rows, and the collector user name it was measured for.

export default async function AddAiCodeMeasuredMinutesMigration(databaseConfigId?: string) {
	return await migrationHelper({
		clickhouseMigrationId: "add-ai-code-measured-minutes",
		databaseConfigId,
		queries: [
			`ALTER TABLE ${AI_CODE_REWORK_TABLE} ADD COLUMN IF NOT EXISTS measured_minutes Float32 DEFAULT 0`,
			`ALTER TABLE ${AI_CODE_REWORK_TABLE} ADD COLUMN IF NOT EXISTS measured_user String DEFAULT ''`,
		],
	});
}
