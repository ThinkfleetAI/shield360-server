import migrationHelper from "./migration-helper";
import { SHIELD360_PROVIDER_MODELS_TABLE_NAME } from "@/lib/platform/providers/table-details";

const MIGRATION_ID = "add-provider-models-tiered-prices";

/**
 * Prices that depend on more than the token kind.
 *
 * A one-hour cache write costs 2x input on Anthropic where a five-minute one
 * costs 1.25x; and some models charge more for a request whose prompt passes a
 * threshold (OpenAI's GPT-5 family above 272K tokens, Claude Haiku 5.5 above
 * 100K). Zero means "no separate price": one-hour writes then fall back to the
 * five-minute rate and no long-context premium applies.
 */
export default async function AddProviderModelsTieredPricesMigration(databaseConfigId?: string) {
	const table = SHIELD360_PROVIDER_MODELS_TABLE_NAME;
	return migrationHelper({
		clickhouseMigrationId: MIGRATION_ID,
		databaseConfigId,
		queries: [
			`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS cache_creation_1h_price_per_m_token Float64 DEFAULT 0 AFTER cache_creation_price_per_m_token`,
			`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS long_context_threshold_tokens UInt32 DEFAULT 0 AFTER cache_creation_1h_price_per_m_token`,
			`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS long_context_input_price_per_m_token Float64 DEFAULT 0 AFTER long_context_threshold_tokens`,
			`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS long_context_output_price_per_m_token Float64 DEFAULT 0 AFTER long_context_input_price_per_m_token`,
			`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS long_context_cache_read_price_per_m_token Float64 DEFAULT 0 AFTER long_context_output_price_per_m_token`,
			`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS long_context_cache_creation_price_per_m_token Float64 DEFAULT 0 AFTER long_context_cache_read_price_per_m_token`,
		],
	});
}
