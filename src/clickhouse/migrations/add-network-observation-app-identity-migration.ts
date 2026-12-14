import migrationHelper from "./migration-helper";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";

const MIGRATION_ID = "add-network-observation-app-identity";

/**
 * SHIELD: AI app detection. Network observations say what kind of host a
 * process reached (a model API, an AI product's own service, or the
 * organisation's own endpoint) and what the process is: its macOS bundle
 * identifier and signing team, its product name, and for generic runtimes
 * (python, node…) the executable that started it. Added to tables made before
 * these columns existed; additive only, so older collectors' rows read as
 * empty.
 */
export default async function AddNetworkObservationAppIdentityMigration(databaseConfigId?: string) {
	const table = COLLECTOR_TABLES.networkObservations;
	return migrationHelper({
		clickhouseMigrationId: MIGRATION_ID,
		databaseConfigId,
		queries: [
			`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS endpoint_kind LowCardinality(String) DEFAULT '' AFTER key_fingerprints`,
			`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS bundle_id String DEFAULT '' AFTER endpoint_kind`,
			`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS app_name String DEFAULT '' AFTER bundle_id`,
			`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS signer_team LowCardinality(String) DEFAULT '' AFTER app_name`,
			`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS parent_process String DEFAULT '' AFTER signer_team`,
		],
	});
}
