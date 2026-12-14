import migrationHelper from "./migration-helper";
import { createGuardReachTableQuery } from "@/lib/security/patch-feed/guard-reach-store";

const MIGRATION_ID = "create-rasp-guard-reach";

/**
 * SHIELD: virtual patching — CVE function guards: what each app's SDK
 * reported of its guards (wrapped, calls, calls with request input), kept
 * beside the components report it arrives with. Additive only.
 */
export default async function CreateRaspGuardReachMigration(databaseConfigId?: string) {
	return migrationHelper({
		clickhouseMigrationId: MIGRATION_ID,
		databaseConfigId,
		queries: [createGuardReachTableQuery()],
	});
}
