import migrationHelper from "./migration-helper";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";

const MIGRATION_ID = "add-ai-software-evidence";

/**
 * SHIELD: AI inside installed apps — the AI signatures the collector found in
 * an application's own files ("npm:openai,model:onnx"). Additive; tables
 * created after this change already have it (AI_SOFTWARE_SCHEMA).
 */
export default async function AddAiSoftwareEvidenceMigration(databaseConfigId?: string) {
	return migrationHelper({
		clickhouseMigrationId: MIGRATION_ID,
		databaseConfigId,
		queries: [`ALTER TABLE ${COLLECTOR_TABLES.aiSoftware} ADD COLUMN IF NOT EXISTS evidence String AFTER scan`],
	});
}
