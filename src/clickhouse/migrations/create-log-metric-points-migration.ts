import migrationHelper from "./migration-helper";
import { LOG_METRIC_POINTS_DDL } from "@/lib/platform/logs/metrics/schema";

const MIGRATION_ID = "create-log-metric-points";

/**
 * SHIELD: log-based metrics — the table their points are written to
 * (lib/platform/logs/metrics/schema.ts). Metadata only: nothing existing is read.
 */
export default async function CreateLogMetricPointsMigration(databaseConfigId?: string) {
	return migrationHelper({
		clickhouseMigrationId: MIGRATION_ID,
		databaseConfigId,
		queries: [LOG_METRIC_POINTS_DDL],
	});
}
