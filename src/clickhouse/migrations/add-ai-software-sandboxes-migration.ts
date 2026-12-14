import migrationHelper from "./migration-helper";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";

const MIGRATION_ID = "add-ai-software-sandboxes";

/**
 * SHIELD: agent sandboxes — how many sandboxes a runtime that runs them
 * (NVIDIA OpenShell's gateway) had running when the collector looked. A count
 * only. Additive; tables created after this change already have it
 * (AI_SOFTWARE_SCHEMA).
 */
export default async function AddAiSoftwareSandboxesMigration(databaseConfigId?: string) {
	return migrationHelper({
		clickhouseMigrationId: MIGRATION_ID,
		databaseConfigId,
		queries: [`ALTER TABLE ${COLLECTOR_TABLES.aiSoftware} ADD COLUMN IF NOT EXISTS sandboxes UInt32 DEFAULT 0 AFTER evidence`],
	});
}
