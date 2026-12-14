import migrationHelper from "./migration-helper";
import { RASP_VULNERABILITIES_SCHEMA, createTableQuery } from "@/lib/platform/collector/schema";

const MIGRATION_ID = "create-rasp-vulnerabilities";

/**
 * SHIELD: passive IAST — the vulnerabilities apps' SDKs reported during
 * normal traffic (sdk/rasp/README.md "Passive IAST"), keyed by fingerprint.
 * The table's shape lives with the collector tables, whose ingest writes it.
 * Additive only.
 */
export default async function CreateRaspVulnerabilitiesMigration(databaseConfigId?: string) {
	return migrationHelper({
		clickhouseMigrationId: MIGRATION_ID,
		databaseConfigId,
		queries: [createTableQuery(RASP_VULNERABILITIES_SCHEMA)],
	});
}
