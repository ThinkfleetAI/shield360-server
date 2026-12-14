import migrationHelper from "./migration-helper";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";

const MIGRATION_ID = "add-collector-usage-cache-tiers";

/**
 * One-hour cache writes and the plan tier on collector usage.
 *
 * Both default for rows already collected: no one-hour writes (every write was
 * priced as a five-minute one before the split was read, which is what the
 * default keeps) and no tier.
 */
export default async function AddCollectorUsageCacheTiersMigration(databaseConfigId?: string) {
	return migrationHelper({
		clickhouseMigrationId: MIGRATION_ID,
		databaseConfigId,
		queries: [
			`ALTER TABLE ${COLLECTOR_TABLES.usage} ADD COLUMN IF NOT EXISTS plan_tier LowCardinality(String) DEFAULT '' AFTER overage_enabled`,
			`ALTER TABLE ${COLLECTOR_TABLES.usage} ADD COLUMN IF NOT EXISTS cache_write_1h_tokens UInt64 DEFAULT 0 AFTER cache_write_tokens`,
		],
	});
}
