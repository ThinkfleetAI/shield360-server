import migrationHelper from "./migration-helper";
import { WEB_ANALYTICS_DDL } from "@/lib/platform/web-analytics/schema";

const MIGRATION_ID = "create-web-analytics-tables";

/**
 * SHIELD: web analytics — page views, the identity graph's links and the
 * daily page rollup with the view that fills it (lib/platform/web-analytics/schema.ts).
 * Metadata only: nothing existing is read. Only the browser ingest writes.
 */
export default async function CreateWebAnalyticsTablesMigration(databaseConfigId?: string) {
	return migrationHelper({
		clickhouseMigrationId: MIGRATION_ID,
		databaseConfigId,
		queries: WEB_ANALYTICS_DDL,
	});
}
