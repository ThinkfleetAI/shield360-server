import migrationHelper from "./migration-helper";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";

const MIGRATION_ID = "add-guard-events-policy-version";

/**
 * SHIELD: which policy made a guard decision (the version the device was
 * handed) and the reason a warned person gave for sending anyway, both from
 * the browser extension. Added to tables made before these columns existed.
 */
export default async function AddGuardEventsPolicyVersionMigration(databaseConfigId?: string) {
	const table = COLLECTOR_TABLES.guardEvents;
	return migrationHelper({
		clickhouseMigrationId: MIGRATION_ID,
		databaseConfigId,
		queries: [
			`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS policy_version LowCardinality(String) DEFAULT '' AFTER subject`,
			`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS override_reason String DEFAULT '' AFTER policy_version`,
		],
	});
}
