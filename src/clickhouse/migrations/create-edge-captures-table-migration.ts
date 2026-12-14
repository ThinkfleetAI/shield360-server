import migrationHelper from "./migration-helper";
import { CREATE_EDGE_CAPTURES_TABLE } from "@/lib/platform/capture/table";

const MIGRATION_ID = "create-edge-captures-table";

/**
 * SHIELD: content capture — request and response contents Shield360 Edge
 * captured where the organisation opted in (lib/platform/capture). Empty
 * until then; its shape lives with the capture ingest that writes it.
 */
export default async function CreateEdgeCapturesTableMigration(databaseConfigId?: string) {
	return migrationHelper({
		clickhouseMigrationId: MIGRATION_ID,
		databaseConfigId,
		queries: [CREATE_EDGE_CAPTURES_TABLE],
	});
}
