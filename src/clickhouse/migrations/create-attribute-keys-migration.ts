import migrationHelper from "./migration-helper";
import { attributeKeysQueries } from "@/lib/platform/telemetry/attribute-keys";

const MIGRATION_ID = "create-attribute-keys";

/**
 * SHIELD: the attribute-keys table and the materialized views that fill it
 * from otel_traces and otel_logs, then a backfill of recent rows. Runs after
 * create-otel-tables so the sources exist in every tenant's database.
 */
export default async function CreateAttributeKeysMigration(databaseConfigId?: string) {
	return migrationHelper({
		clickhouseMigrationId: MIGRATION_ID,
		databaseConfigId,
		queries: attributeKeysQueries(),
	});
}
