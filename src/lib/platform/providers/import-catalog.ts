import { dataCollector } from "@/lib/platform/common";
import Sanitizer from "@/utils/sanitizer";
import {
	SHIELD360_PROVIDER_METADATA_TABLE_NAME,
	SHIELD360_PROVIDER_MODELS_TABLE_NAME,
} from "@/lib/platform/providers/table-details";
import type { ModelRow } from "@/lib/platform/providers/litellm";
import {
	REFRESHABLE_SOURCES,
	priceChangeLooksWrong,
	priceSourceOf,
} from "@/lib/platform/providers/provenance";

// Writing a batch of models and providers into one tenant's catalogue.
//
// Shared by the LiteLLM import an administrator triggers, the gateway import,
// and the scheduled refresh. Providers are added when missing. Models are
// added when missing and, when the caller asks for a refresh, brought up to
// date when they were imported before — a row a person created or whose
// price a person changed is theirs and is never written by an import.

export type ProviderRow = {
	provider_id: string;
	display_name: string;
	description: string;
	requires_vault: boolean;
	config_schema: string;
	is_default: boolean;
};

export type ImportResult = {
	/** Models added. */
	imported: number;
	/** Models already present and left as they were. */
	skipped: number;
	/** Models whose default price was brought up to date (refresh only). */
	updated: number;
	/** Models whose price a person overrode, so the refresh left them alone. */
	protected: number;
	/** Price moves too large to apply unattended; reported for a person. */
	held: HeldChange[];
	providersImported: number;
	providersSkipped: number;
};

export type HeldChange = {
	provider: string;
	model_id: string;
	field: "input" | "output";
	current: number;
	incoming: number;
};

export type ImportOptions = {
	/** Update rows imported earlier, where prices changed. Never manual or overridden rows. */
	refresh?: boolean;
};

type ExistingRow = {
	provider: string;
	model_id: string;
	price_source: string;
	overridden_at: string | null;
	input_price_per_m_token: number;
	output_price_per_m_token: number;
	cache_read_price_per_m_token: number;
	cache_creation_price_per_m_token: number;
	cache_creation_1h_price_per_m_token?: number;
	long_context_threshold_tokens?: number;
	long_context_input_price_per_m_token?: number;
	long_context_output_price_per_m_token?: number;
	long_context_cache_read_price_per_m_token?: number;
	long_context_cache_creation_price_per_m_token?: number;
	context_window: number;
};

/** SHIELD: the price columns beyond the base four, compared and refreshed alike. */
const TIERED_PRICE_FIELDS = [
	"cache_creation_1h_price_per_m_token",
	"long_context_threshold_tokens",
	"long_context_input_price_per_m_token",
	"long_context_output_price_per_m_token",
	"long_context_cache_read_price_per_m_token",
	"long_context_cache_creation_price_per_m_token",
] as const;

const key = (m: { provider: string; model_id: string }) => `${m.provider}::${m.model_id}`;

const same = (a: number, b: number) => Math.abs((Number(a) || 0) - (Number(b) || 0)) < 1e-9;

function rowChanged(existing: ExistingRow, incoming: ModelRow): boolean {
	return (
		!same(existing.input_price_per_m_token, incoming.input_price_per_m_token) ||
		!same(existing.output_price_per_m_token, incoming.output_price_per_m_token) ||
		!same(existing.cache_read_price_per_m_token, incoming.cache_read_price_per_m_token) ||
		!same(existing.cache_creation_price_per_m_token, incoming.cache_creation_price_per_m_token) ||
		TIERED_PRICE_FIELDS.some((field) => !same(existing[field] ?? 0, incoming[field] ?? 0)) ||
		Number(existing.context_window) !== Number(incoming.context_window) ||
		priceSourceOf(existing.price_source) !== incoming.price_source
	);
}

/**
 * Whether a refresh may write this row at all.
 *
 * Only rows an import created (or the platform seeded), and only while nobody
 * has overridden them. The check is repeated in the WHERE clause of the
 * update, so a row overridden between the read and the write is still safe.
 */
export function refreshable(existing: ExistingRow): boolean {
	if (existing.overridden_at) return false;
	return REFRESHABLE_SOURCES.has(priceSourceOf(existing.price_source));
}

/** Splits a refresh candidate into an applied update or a held change. */
export function classifyChange(existing: ExistingRow, incoming: ModelRow): HeldChange | null {
	if (priceChangeLooksWrong(existing.input_price_per_m_token, incoming.input_price_per_m_token)) {
		return {
			provider: incoming.provider,
			model_id: incoming.model_id,
			field: "input",
			current: Number(existing.input_price_per_m_token) || 0,
			incoming: incoming.input_price_per_m_token,
		};
	}
	if (priceChangeLooksWrong(existing.output_price_per_m_token, incoming.output_price_per_m_token)) {
		return {
			provider: incoming.provider,
			model_id: incoming.model_id,
			field: "output",
			current: Number(existing.output_price_per_m_token) || 0,
			incoming: incoming.output_price_per_m_token,
		};
	}
	return null;
}

const UPDATE_CHUNK = 200;

const literal = (value: string) => `'${Sanitizer.sanitizeValue(value)}'`;
const num = (value: number) => String(Number(value) || 0);

/**
 * One mutation per chunk of changed rows.
 *
 * ClickHouse rewrites whole parts for an UPDATE, so one statement per row
 * would be a poor way to move fifty prices. A `multiIf` keyed on the row
 * chooses each row's new value inside a single statement, and the WHERE
 * clause repeats the guard: only rows nobody overrode, only rows an import
 * owns.
 */
export function refreshUpdateQuery(
	rows: ModelRow[],
	/** SHIELD: which sources the update may touch; a seed update passes only "seed". */
	allowedSources: ReadonlySet<string> = REFRESHABLE_SOURCES
): string {
	const match = (row: ModelRow) => `(provider = ${literal(row.provider)} AND model_id = ${literal(row.model_id)})`;
	const column = (pick: (row: ModelRow) => string, fallback: string) =>
		`multiIf(${rows.map((row) => `${match(row)}, ${pick(row)}`).join(", ")}, ${fallback})`;
	const keys = rows.map((row) => `(${literal(row.provider)}, ${literal(row.model_id)})`).join(", ");
	const sources = Array.from(allowedSources).map((source) => `'${source}'`).join(", ");
	return `
		ALTER TABLE ${SHIELD360_PROVIDER_MODELS_TABLE_NAME}
		UPDATE
			input_price_per_m_token = ${column((r) => num(r.input_price_per_m_token), "input_price_per_m_token")},
			output_price_per_m_token = ${column((r) => num(r.output_price_per_m_token), "output_price_per_m_token")},
			cache_read_price_per_m_token = ${column((r) => num(r.cache_read_price_per_m_token), "cache_read_price_per_m_token")},
			cache_creation_price_per_m_token = ${column((r) => num(r.cache_creation_price_per_m_token), "cache_creation_price_per_m_token")},
			${TIERED_PRICE_FIELDS.map((field) => `${field} = ${column((r) => num(r[field] ?? 0), field)}`).join(",\n\t\t\t")},
			context_window = ${column((r) => String(Math.max(0, Math.trunc(Number(r.context_window) || 0))), "context_window")},
			price_source = ${column((r) => literal(r.price_source), "price_source")},
			updated_at = now()
		WHERE (provider, model_id) IN (${keys})
			AND overridden_at IS NULL
			AND price_source IN (${sources})
	`;
}

function chunk<T>(items: T[], size: number): T[][] {
	const out: T[][] = [];
	for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
	return out;
}

export async function importCatalog(
	databaseConfigId: string,
	input: { models: ModelRow[]; providers?: ProviderRow[] },
	options: ImportOptions = {}
): Promise<ImportResult | { error: string }> {
	let providersImported = 0;
	let providersSkipped = 0;

	const providers = input.providers ?? [];
	if (providers.length > 0) {
		const { data: existing } = await dataCollector(
			{ query: `SELECT provider_id FROM ${SHIELD360_PROVIDER_METADATA_TABLE_NAME} FINAL` },
			"query",
			databaseConfigId
		);
		const have = new Set(((existing as { provider_id: string }[]) || []).map((r) => r.provider_id));
		const toInsert = providers.filter((p) => p.provider_id && !have.has(p.provider_id));
		providersSkipped = providers.length - toInsert.length;
		if (toInsert.length > 0) {
			const { err } = await dataCollector(
				{ table: SHIELD360_PROVIDER_METADATA_TABLE_NAME, values: toInsert },
				"insert",
				databaseConfigId
			);
			if (err) return { error: String(err) };
			providersImported = toInsert.length;
		}
	}

	let imported = 0;
	let skipped = 0;
	let updated = 0;
	let protectedRows = 0;
	const held: HeldChange[] = [];

	if (input.models.length > 0) {
		const { data: existing, err: readErr } = await dataCollector(
			{
				query: `
				SELECT provider, model_id, price_source, overridden_at,
					input_price_per_m_token, output_price_per_m_token,
					cache_read_price_per_m_token, cache_creation_price_per_m_token,
					${TIERED_PRICE_FIELDS.join(", ")},
					context_window
				FROM ${SHIELD360_PROVIDER_MODELS_TABLE_NAME}`,
			},
			"query",
			databaseConfigId
		);
		if (readErr) return { error: String(readErr) };
		const have = new Map<string, ExistingRow>();
		for (const row of (existing as ExistingRow[]) || []) have.set(key(row), row);

		const toInsert: ModelRow[] = [];
		const toUpdate: ModelRow[] = [];
		for (const model of input.models) {
			const current = have.get(key(model));
			if (!current) {
				toInsert.push(model);
				continue;
			}
			if (!options.refresh) {
				skipped += 1;
				continue;
			}
			if (!refreshable(current)) {
				protectedRows += 1;
				continue;
			}
			if (!rowChanged(current, model)) {
				skipped += 1;
				continue;
			}
			const suspicious = classifyChange(current, model);
			if (suspicious) {
				held.push(suspicious);
				continue;
			}
			toUpdate.push(model);
		}

		if (toInsert.length > 0) {
			const { err } = await dataCollector(
				{ table: SHIELD360_PROVIDER_MODELS_TABLE_NAME, values: toInsert },
				"insert",
				databaseConfigId
			);
			if (err) return { error: String(err) };
			imported = toInsert.length;
		}

		for (const batch of chunk(toUpdate, UPDATE_CHUNK)) {
			const { err } = await dataCollector({ query: refreshUpdateQuery(batch) }, "exec", databaseConfigId);
			if (err) return { error: String(err) };
			updated += batch.length;
		}
	}

	return { imported, skipped, updated, protected: protectedRows, held, providersImported, providersSkipped };
}

/** A metadata row for a provider we have models for but no entry yet. */
export function providerRow(id: string): ProviderRow {
	return {
		provider_id: id,
		display_name: id.charAt(0).toUpperCase() + id.slice(1),
		description: "",
		requires_vault: true,
		config_schema: "{}",
		is_default: false,
	};
}
