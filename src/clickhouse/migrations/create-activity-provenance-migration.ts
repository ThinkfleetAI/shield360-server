import { PROVENANCE_TABLE_DDL } from "@/lib/platform/provenance/record";
import migrationHelper from "./migration-helper";

const MIGRATION_ID = "create-activity-provenance-table";

/**
 * SHIELD: activity provenance — one record per action an AI agent took
 * (lib/platform/provenance/record.ts). Written by the platform at ingest;
 * kept like the other compliance evidence, seven years. Tenant first in the
 * sort key, as in every collector table.
 */
export default async function CreateActivityProvenanceMigration(databaseConfigId?: string) {
	return migrationHelper({
		clickhouseMigrationId: MIGRATION_ID,
		databaseConfigId,
		queries: [PROVENANCE_TABLE_DDL],
	});
}
