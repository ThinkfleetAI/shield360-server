import migrationHelper from "./migration-helper";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { INSPECTION_FINDINGS_DDL, INSPECTION_FINDINGS_TABLE } from "@/lib/platform/connectors/inspection/findings";

const MIGRATION_ID = "add-security-app-identity";

/**
 * SHIELD: security per app — the app (its service.name) a guard decision, a
 * prompt-injection detection or a sensitive-data finding is about, in a
 * column of its own (lib/security/app-identity.ts). Added to tables made
 * before the columns existed; nothing is backfilled, so older rows read as no
 * app (their `client` still names an SDK app as before). The findings table
 * is otherwise made on a first scan, so it is made here if it is missing.
 */
export default async function AddSecurityAppIdentityMigration(databaseConfigId?: string) {
	return migrationHelper({
		clickhouseMigrationId: MIGRATION_ID,
		databaseConfigId,
		queries: [
			`ALTER TABLE ${COLLECTOR_TABLES.guardEvents} ADD COLUMN IF NOT EXISTS app LowCardinality(String) DEFAULT ''`,
			`ALTER TABLE ${COLLECTOR_TABLES.injectionEvents} ADD COLUMN IF NOT EXISTS app LowCardinality(String) DEFAULT ''`,
			INSPECTION_FINDINGS_DDL,
			`ALTER TABLE ${INSPECTION_FINDINGS_TABLE} ADD COLUMN IF NOT EXISTS service_name LowCardinality(String) DEFAULT ''`,
		],
	});
}
