import migrationHelper from "./migration-helper";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";

const MIGRATION_ID = "add-collector-usage-overage";

export default async function AddCollectorUsageOverageMigration(databaseConfigId?: string) {
	return migrationHelper({
		clickhouseMigrationId: MIGRATION_ID,
		databaseConfigId,
		queries: [
			`ALTER TABLE ${COLLECTOR_TABLES.usage} ADD COLUMN IF NOT EXISTS overage_enabled UInt8 AFTER plan`,
		],
	});
}
