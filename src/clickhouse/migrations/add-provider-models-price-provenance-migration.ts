import migrationHelper from "./migration-helper";
import { SHIELD360_PROVIDER_MODELS_TABLE_NAME } from "@/lib/platform/providers/table-details";

const MIGRATION_ID = "add-provider-models-price-provenance";

/**
 * Where each price came from, and whether somebody overrode it.
 *
 * `price_source` says who put the number there: the platform's seed, the
 * public LiteLLM list, the tenant's gateway, or a person. `overridden_at` is
 * set when a person changes a price on a row they did not create, and it is
 * what a scheduled refresh checks before touching anything.
 *
 * Rows that exist already are classified by what is known of them: the
 * seeded defaults carry is_default, everything else was typed or pasted in
 * by an administrator and stays theirs.
 */
export default async function AddProviderModelsPriceProvenanceMigration(
	databaseConfigId?: string
) {
	const queries = [
		`ALTER TABLE ${SHIELD360_PROVIDER_MODELS_TABLE_NAME} ADD COLUMN IF NOT EXISTS price_source LowCardinality(String) DEFAULT 'manual' AFTER is_default`,
		`ALTER TABLE ${SHIELD360_PROVIDER_MODELS_TABLE_NAME} ADD COLUMN IF NOT EXISTS overridden_at Nullable(DateTime) AFTER price_source`,
		`ALTER TABLE ${SHIELD360_PROVIDER_MODELS_TABLE_NAME} UPDATE price_source = 'seed' WHERE is_default = 1 AND price_source = 'manual'`,
	];

	const { migrationExist, queriesRun } = await migrationHelper({
		clickhouseMigrationId: MIGRATION_ID,
		databaseConfigId,
		queries,
	});

	return { migrationExist, queriesRun };
}
