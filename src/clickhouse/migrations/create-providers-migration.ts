import { dataCollector } from "@/lib/platform/common";
import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import asaw from "@/utils/asaw";
import { getDBConfigByIdInternal, getDBConfigByUser } from "@/lib/db-config";
import {
	SHIELD360_PROVIDERS_TABLE_NAME,
	SHIELD360_PROVIDER_MODELS_TABLE_NAME,
} from "@/lib/platform/providers/table-details";
import {
	SHIELD360_OPENGROUND_CONFIG_TABLE_NAME,
	SHIELD360_OPENGROUND_CUSTOM_MODELS_TABLE_NAME,
} from "@/lib/platform/openground/table-details";
import { DEFAULT_MODELS_BY_PROVIDER, defaultModelRow } from "@/lib/platform/providers/default-models";
import { consoleLog } from "@/utils/log";

const MIGRATION_ID = "create-providers-and-provider-models-tables";

/**
 * Which of the legacy openground tables this database still has.
 *
 * Only installs that predate the provider tables have them. Copying from a
 * table that does not exist makes ClickHouse log an error for every fresh
 * install, so the copy is skipped instead of attempted. A lookup that fails
 * reports none, which skips the copy: the tables it would read from are the
 * optional part of this migration.
 */
export async function existingLegacyTables(
	databaseConfigId: string
): Promise<Set<string>> {
	const names = [
		SHIELD360_OPENGROUND_CONFIG_TABLE_NAME,
		SHIELD360_OPENGROUND_CUSTOM_MODELS_TABLE_NAME,
	];
	const { data, err } = await dataCollector(
		{
			query: `
				SELECT name
				FROM system.tables
				WHERE database = currentDatabase()
					AND name IN (${names.map((name) => `'${name}'`).join(", ")})
			`,
		},
		"query",
		databaseConfigId
	);
	if (err) return new Set();

	return new Set(
		(Array.isArray(data) ? data : [])
			.map((row) =>
				row && typeof row === "object" ? String((row as { name?: unknown }).name ?? "") : ""
			)
			.filter(Boolean)
	);
}

/**
 * Creates the new independent provider management tables:
 *  - shield360_providers — provider API key configs
 *  - shield360_provider_models — ALL models (seeded defaults + user-created)
 *
 * Each ClickHouse instance is its own scope, so no database_config_id column
 * is needed inside these tables — the dataCollector routes to the right
 * ClickHouse via the databaseConfigId argument.
 *
 * On first run, copies data from the legacy openground-scoped tables and seeds
 * default (built-in) models from the static registry so all models are editable.
 */
export default async function CreateProvidersMigration(databaseConfigId?: string) {
	const [, dbConfig] = await asaw(
		databaseConfigId
			? getDBConfigByIdInternal({ id: databaseConfigId })
			: getDBConfigByUser(true)
	);

	if (!dbConfig?.id) return { err: getMessage().DATABASE_CONFIG_NOT_FOUND };

	// Check if migration already ran
	const [, migrationExist] = await asaw(
		prisma.clickhouseMigrations.findFirst({
			where: {
				AND: {
					databaseConfigId: dbConfig.id,
					clickhouseMigrationId: MIGRATION_ID,
				},
			},
		})
	);

	if (migrationExist?.id) {
		return { migrationExist: true };
	}

	// 1. Create shield360_providers (provider configs / API key associations)
	const providersTableQuery = `
		CREATE TABLE IF NOT EXISTS ${SHIELD360_PROVIDERS_TABLE_NAME} (
			id UUID DEFAULT generateUUIDv4(),
			user_id String,
			provider String,
			vault_id String,
			model_id Nullable(String),
			is_active Boolean DEFAULT true,
			created_at DateTime DEFAULT now(),
			updated_at DateTime DEFAULT now(),

			INDEX id_index (id) TYPE bloom_filter GRANULARITY 1,
			INDEX provider_index (provider) TYPE bloom_filter GRANULARITY 1,
			INDEX active_index (is_active) TYPE bloom_filter GRANULARITY 1
		) ENGINE = MergeTree()
		ORDER BY (user_id, provider);
	`;

	// 2. Create shield360_provider_models (ALL models — seeded defaults + user-created)
	const modelsTableQuery = `
		CREATE TABLE IF NOT EXISTS ${SHIELD360_PROVIDER_MODELS_TABLE_NAME} (
			id UUID DEFAULT generateUUIDv4(),
			provider String,
			model_id String,
			display_name String,
			model_type String DEFAULT 'chat',
			context_window UInt32 DEFAULT 4096,
			input_price_per_m_token Float64 DEFAULT 0,
			output_price_per_m_token Float64 DEFAULT 0,
			cache_read_price_per_m_token Float64 DEFAULT 0,
			cache_creation_price_per_m_token Float64 DEFAULT 0,
			capabilities Array(String) DEFAULT [],
			is_default Boolean DEFAULT false,

			created_by_user_id String DEFAULT '',
			created_at DateTime DEFAULT now(),
			updated_at DateTime DEFAULT now()
		) ENGINE = MergeTree()
		PRIMARY KEY (provider, model_id)
		ORDER BY (provider, model_id, created_at);
	`;

	const createResults = await Promise.all([
		dataCollector({ query: providersTableQuery }, "exec", dbConfig.id),
		dataCollector({ query: modelsTableQuery }, "exec", dbConfig.id),
	]);

	const createErrors = createResults.filter((res) => res.err);
	if (createErrors.length > 0) {
		console.error("Providers migration create errors:", createErrors);
		return { err: getMessage().OPERATION_FAILED };
	}

	const legacyTables = await existingLegacyTables(dbConfig.id);

	// 3. Copy existing data from legacy openground_configs -> shield360_providers
	// dataCollector returns { err } instead of throwing for missing tables.
	if (!legacyTables.has(SHIELD360_OPENGROUND_CONFIG_TABLE_NAME)) {
		consoleLog("No legacy openground_configs table — nothing to copy");
	} else {
		try {
			const copyConfigsQuery = `
				INSERT INTO ${SHIELD360_PROVIDERS_TABLE_NAME}
					(id, user_id, provider, vault_id, model_id, is_active, created_at, updated_at)
				SELECT id, user_id, provider, vault_id, model_id, is_active, created_at, updated_at
				FROM ${SHIELD360_OPENGROUND_CONFIG_TABLE_NAME}
			`;
			const copyConfigs = await dataCollector(
				{ query: copyConfigsQuery },
				"exec",
				dbConfig.id
			);
			if (copyConfigs?.err) {
				consoleLog("Legacy openground_configs not found or empty — skipping copy");
			}
		} catch (e) {
			consoleLog("Legacy openground_configs not found or empty — skipping copy");
		}
	}

	// 4. Copy existing custom models from legacy custom_models -> shield360_provider_models
	if (!legacyTables.has(SHIELD360_OPENGROUND_CUSTOM_MODELS_TABLE_NAME)) {
		consoleLog("No legacy openground_custom_models table — nothing to copy");
	} else {
		try {
			const copyModelsQuery = `
				INSERT INTO ${SHIELD360_PROVIDER_MODELS_TABLE_NAME}
					(id, provider, model_id, display_name, model_type, context_window,
					 input_price_per_m_token, output_price_per_m_token, capabilities,
					 is_default, created_by_user_id, created_at, updated_at)
				SELECT
					id, provider, model_id, display_name,
					COALESCE(model_type, 'chat') as model_type,
					context_window, input_price_per_m_token, output_price_per_m_token,
					capabilities,
					false as is_default,
					created_by_user_id, created_at, updated_at
				FROM ${SHIELD360_OPENGROUND_CUSTOM_MODELS_TABLE_NAME}
			`;
			const copyModels = await dataCollector(
				{ query: copyModelsQuery },
				"exec",
				dbConfig.id
			);
			if (copyModels?.err) {
				consoleLog("Legacy openground_custom_models not found or empty — skipping copy");
			}
		} catch (e) {
			consoleLog("Legacy openground_custom_models not found or empty — skipping copy");
		}
	}

	// 5. Seed default models from the static registry.
	//    Skip any (provider, model_id) that already exists (user may have copied one in step 4).
	const defaultModelValues: Record<string, unknown>[] = [];
	for (const [provider, models] of Object.entries(DEFAULT_MODELS_BY_PROVIDER)) {
		for (const model of models) {
			// SHIELD: one row shape for every seed (default-models.ts). The
			// tiered-price columns arrive in a later migration, so they are
			// left to it here.
			const {
				cache_creation_1h_price_per_m_token: _oneHour,
				long_context_threshold_tokens: _threshold,
				long_context_input_price_per_m_token: _lcInput,
				long_context_output_price_per_m_token: _lcOutput,
				long_context_cache_read_price_per_m_token: _lcRead,
				long_context_cache_creation_price_per_m_token: _lcWrite,
				...row
			} = defaultModelRow(provider, model);
			defaultModelValues.push({ ...row, created_by_user_id: "" });
		}
	}

	const existingQuery = `
		SELECT provider, model_id
		FROM ${SHIELD360_PROVIDER_MODELS_TABLE_NAME}
	`;
	const { data: existingRows } = await dataCollector(
		{ query: existingQuery },
		"query",
		dbConfig.id
	);

	const existingKeys = new Set(
		((existingRows as any[]) || []).map((r) => `${r.provider}::${r.model_id}`)
	);

	const toSeed = defaultModelValues.filter(
		(m) => !existingKeys.has(`${m.provider}::${m.model_id}`)
	);

	if (toSeed.length > 0) {
		const { err: seedErr } = await dataCollector(
			{
				table: SHIELD360_PROVIDER_MODELS_TABLE_NAME,
				values: toSeed,
			},
			"insert",
			dbConfig.id
		);

		if (seedErr) {
			console.error("Error seeding default models:", seedErr);
			return { err: getMessage().OPERATION_FAILED };
		}
	}

	// Record migration success
	await prisma.clickhouseMigrations.create({
		data: {
			databaseConfigId: dbConfig.id,
			clickhouseMigrationId: MIGRATION_ID,
		},
	});

	return { data: "Providers migration successful" };
}
