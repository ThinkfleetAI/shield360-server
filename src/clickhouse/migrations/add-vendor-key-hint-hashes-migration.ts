import migrationHelper from "./migration-helper";
import { VENDOR_KEYS_TABLE } from "@/lib/platform/spend/table-details";

const MIGRATION_ID = "add-vendor-key-hint-hashes";

/**
 * SHIELD: keyed hashes of each vendor key's hint, so spend is matched to the
 * keys machines use without keeping any character of a key. Syncs write the
 * `hint` column empty from now on; hints already stored are replaced by the
 * next sync of each connector, which rewrites its key list whole.
 */
export default async function AddVendorKeyHintHashesMigration(databaseConfigId?: string) {
	return migrationHelper({
		clickhouseMigrationId: MIGRATION_ID,
		databaseConfigId,
		queries: [
			`ALTER TABLE ${VENDOR_KEYS_TABLE} ADD COLUMN IF NOT EXISTS hint_hash String DEFAULT '' AFTER hint`,
			`ALTER TABLE ${VENDOR_KEYS_TABLE} ADD COLUMN IF NOT EXISTS shape_hash String DEFAULT '' AFTER hint_hash`,
		],
	});
}
