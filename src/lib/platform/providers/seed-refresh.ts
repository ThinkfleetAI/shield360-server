import { DEFAULT_MODELS_BY_PROVIDER, defaultModelRow } from "@/lib/platform/providers/default-models";
import type { ModelRow } from "@/lib/platform/providers/litellm";

// SHIELD: which default price rows a tenant's catalogue lacks, and which of
// its rows are still the platform's untouched seed. Read by the
// seed-current-model-prices migration.

export type ExistingPriceRow = {
	provider: string;
	model_id: string;
	price_source: string;
	overridden_at: string | null;
};

/** The rows to insert and the seed rows to update, given what a tenant has. */
export function planSeedRefresh(existing: ExistingPriceRow[]): { insert: ModelRow[]; update: ModelRow[] } {
	const have = new Map(existing.map((row) => [`${row.provider}::${row.model_id}`, row]));
	const insert: ModelRow[] = [];
	const update: ModelRow[] = [];
	const seen = new Set<string>();
	for (const [provider, models] of Object.entries(DEFAULT_MODELS_BY_PROVIDER)) {
		for (const model of models) {
			const key = `${provider}::${model.id}`;
			if (seen.has(key)) continue;
			seen.add(key);
			const row: ModelRow = { ...defaultModelRow(provider, model), price_source: "seed" };
			const current = have.get(key);
			if (!current) insert.push(row);
			else if (current.price_source === "seed" && !current.overridden_at) update.push(row);
		}
	}
	return { insert, update };
}
