import { SHIELD360_BOARD_TABLE_NAME } from "@/lib/platform/manage-dashboard/table-details";
import migrationHelper from "./migration-helper";

// SHIELD: dashboard variables — each board's variable definitions ($service,
// $model, custom lists and queries), as JSON. Boards from before read as none.

export default async function AddBoardVariablesMigration(databaseConfigId?: string) {
	return await migrationHelper({
		clickhouseMigrationId: "add-board-variables",
		databaseConfigId,
		queries: [`ALTER TABLE ${SHIELD360_BOARD_TABLE_NAME} ADD COLUMN IF NOT EXISTS variables String DEFAULT '[]'`],
	});
}
