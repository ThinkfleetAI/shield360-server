import { PROVENANCE_TABLE } from "@/lib/platform/provenance/record";
import migrationHelper from "./migration-helper";

const MIGRATION_ID = "add-activity-provenance-chain";

/**
 * SHIELD: activity provenance integrity — each record's place in its tenant's
 * hash chain (lib/platform/provenance/chain.ts): the chain hash of the record
 * before it and its own. Records written before the chain have both empty and
 * are left out of verification.
 */
export default async function AddActivityProvenanceChainMigration(databaseConfigId?: string) {
	return migrationHelper({
		clickhouseMigrationId: MIGRATION_ID,
		databaseConfigId,
		queries: [
			`ALTER TABLE ${PROVENANCE_TABLE} ADD COLUMN IF NOT EXISTS prev_chain_hash String DEFAULT '' AFTER record_hash`,
			`ALTER TABLE ${PROVENANCE_TABLE} ADD COLUMN IF NOT EXISTS chain_hash String DEFAULT '' AFTER prev_chain_hash`,
		],
	});
}
