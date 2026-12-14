import getMessage from "@/constants/messages";
import { getDBConfigByIdInternal, getDBConfigByUser } from "@/lib/db-config";
import { dataCollector } from "@/lib/platform/common";
import { SHIELD360_PROVIDER_MODELS_TABLE_NAME } from "@/lib/platform/providers/table-details";
import { refreshUpdateQuery } from "@/lib/platform/providers/import-catalog";
import { planSeedRefresh, type ExistingPriceRow } from "@/lib/platform/providers/seed-refresh";
import prisma from "@/lib/prisma";
import asaw from "@/utils/asaw";
import { consoleLog } from "@/utils/log";

// SHIELD: brings an existing tenant's seeded prices up to the current defaults.
//
// Seeds are written once, when a tenant's catalogue is created, so a tenant
// created before Claude 5.x and GPT-5.6 had no rows for them: their usage was
// priced at an older generation's rate or not at all. This adds every default
// a tenant lacks, and rewrites rows that are still the platform's seed and
// that nobody overrode, which also gives them the one-hour cache-write and
// long-context prices. Rows a person typed in, rows an import or gateway owns,
// and every overridden row are left exactly as they are.

const MIGRATION_ID = "seed-current-model-prices-2026-10";

export default async function SeedCurrentModelPricesMigration(databaseConfigId?: string) {
	const [, dbConfig] = await asaw(
		databaseConfigId ? getDBConfigByIdInternal({ id: databaseConfigId }) : getDBConfigByUser(true)
	);
	if (!dbConfig?.id) return { err: getMessage().DATABASE_CONFIG_NOT_FOUND };

	const [, migrationExist] = await asaw(
		prisma.clickhouseMigrations.findFirst({
			where: { AND: { databaseConfigId: dbConfig.id, clickhouseMigrationId: MIGRATION_ID } },
		})
	);
	if (migrationExist?.id) return { migrationExist: true };

	const { data, err } = await dataCollector(
		{
			query: `SELECT provider, model_id, price_source, overridden_at FROM ${SHIELD360_PROVIDER_MODELS_TABLE_NAME}`,
		},
		"query",
		dbConfig.id
	);
	if (err) {
		consoleLog(err);
		return { err: getMessage().OPERATION_FAILED };
	}
	const { insert, update } = planSeedRefresh((data as ExistingPriceRow[]) || []);

	if (insert.length) {
		const { err: insertErr } = await dataCollector(
			{ table: SHIELD360_PROVIDER_MODELS_TABLE_NAME, values: insert },
			"insert",
			dbConfig.id
		);
		if (insertErr) {
			consoleLog(insertErr);
			return { err: getMessage().OPERATION_FAILED };
		}
	}
	if (update.length) {
		// Only rows that are still the seed: the WHERE clause repeats the guard.
		const { err: updateErr } = await dataCollector(
			{ query: refreshUpdateQuery(update, new Set(["seed"])) },
			"exec",
			dbConfig.id
		);
		if (updateErr) {
			consoleLog(updateErr);
			return { err: getMessage().OPERATION_FAILED };
		}
	}

	await asaw(
		prisma.clickhouseMigrations.create({
			data: { databaseConfigId: dbConfig.id, clickhouseMigrationId: MIGRATION_ID },
		})
	);
	// SHIELD: the result shape the orchestrator (index.ts migrationSucceeded)
	// accepts. `{ inserted, updated }` alone read as "did not report successful
	// completion", so a tenant's first run of this migration stopped every
	// migration after it (guard events, vendor spend, …) until a second start.
	return { migrationExist: false, queriesRun: true, data: { inserted: insert.length, updated: update.length } };
}
