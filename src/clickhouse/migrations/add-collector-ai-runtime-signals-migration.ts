import migrationHelper from "./migration-helper";
import { AI_RUNTIME_SCHEMA, createTableQuery } from "@/lib/platform/collector/schema";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";

const MIGRATION_ID = "add-collector-ai-runtime-signals";

/**
 * SHIELD: AI runtime signals.
 *
 * - Network observations gain the AI hostnames a process contacted (only
 *   names the AI catalog matches) and how the provider was attributed
 *   (hostname or address). Older collectors' rows read as empty.
 * - A new table holds applications seen with AI inference loaded (on-device
 *   AI: ONNX Runtime, llama.cpp, Core ML models…).
 *
 * Additive only.
 */
export default async function AddCollectorAiRuntimeSignalsMigration(databaseConfigId?: string) {
	const table = COLLECTOR_TABLES.networkObservations;
	return migrationHelper({
		clickhouseMigrationId: MIGRATION_ID,
		databaseConfigId,
		queries: [
			`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS ai_hosts String DEFAULT '' AFTER parent_process`,
			`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS attribution LowCardinality(String) DEFAULT '' AFTER ai_hosts`,
			createTableQuery(AI_RUNTIME_SCHEMA),
		],
	});
}
