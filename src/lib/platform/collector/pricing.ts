import { connectorDataCollector } from "@/lib/platform/common";
import { SHIELD360_PROVIDER_MODELS_TABLE_NAME } from "@/lib/platform/providers/table-details";
import { isValidTenantId } from "@/lib/platform/collector/tenant";
import { priceSourceOf, rankOf } from "@/lib/platform/providers/provenance";

// Putting a price on what a collector reported.
//
// The collector reports the model a tool used, not what it cost — a machine has
// no business knowing anyone's rate card. Prices come from Manage Models
// (`shield360_provider_models`), the same table the rest of the platform prices
// from.
//
// Names never line up exactly. A tool reports what it calls the model
// ("claude-opus-5"), the price table holds what the provider published
// ("claude-opus-4-7"), and a new release is always priced late. So a match is
// either exact, or the newest priced model of the same family, and which one it
// was is carried through to the report: an approximate price a reader can see
// is worth far more than a precise-looking zero.

export type ModelPrice = {
	modelId: string;
	provider: string;
	/** All per million tokens. */
	input: number;
	output: number;
	cacheRead: number;
	/** Five-minute cache writes (Anthropic's default lifetime). */
	cacheWrite: number;
	/** One-hour cache writes; 0 when the row has no separate price. */
	cacheWrite1h?: number;
	/**
	 * Prices for a request whose prompt is longer than `threshold` tokens
	 * (OpenAI above 272K, Claude Haiku 5.5 above 100K). They apply to the
	 * whole request, per request. Absent when the model has one price
	 * throughout.
	 */
	longContext?: {
		threshold: number;
		input: number;
		output: number;
		cacheRead: number;
		cacheWrite: number;
	};
	/** Who put the price here (provenance.ts); absent means manual. */
	source?: string;
	/** True when a person changed the price on an imported row: a negotiated rate. */
	overridden?: boolean;
	/** ISO time the row last changed, for choosing between equals. */
	updatedAt?: string;
};

export type PriceMatch = {
	price: ModelPrice | null;
	/** How the price was arrived at, for the reader. */
	basis: "exact" | "family" | "unpriced";
	/** The priced model actually used, when it is not the one reported. */
	matchedModel?: string;
};

/**
 * Reduces a model name to something comparable: no provider prefix, no release
 * date, no reasoning-effort suffix, dots as dashes.
 */
export function normalizeModelId(model: string): string {
	return (model || "")
		.toLowerCase()
		.trim()
		.replace(/^[a-z0-9_.-]+\//, "")
		.replace(/[.]/g, "-")
		.replace(/-\d{8}$/, "")
		// Reasoning effort is a request setting, not a different price.
		.replace(/(?:-thinking)?(?:-(?:minimal|low|medium|high|xhigh))?$/, "")
		.replace(/-latest$/, "")
		.replace(/-+/g, "-");
}

/**
 * The family a model belongs to, and the version within it.
 *
 * "claude-opus-4-7" is the family "claude-opus" at version [4, 7], so a report
 * of "claude-opus-5" finds its way to the newest priced Opus rather than to
 * nothing at all.
 */
export function modelFamily(model: string): { family: string; version: number[] } {
	const parts = normalizeModelId(model).split("-");
	const version: number[] = [];
	while (parts.length && /^\d+$/.test(parts[parts.length - 1])) {
		version.unshift(Number(parts.pop()));
	}
	return { family: parts.join("-"), version };
}

function compareVersions(a: number[], b: number[]): number {
	for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
		const diff = (a[i] ?? -1) - (b[i] ?? -1);
		if (diff !== 0) return diff;
	}
	return 0;
}

/**
 * Prices as Manage Models holds them: every priced row, one per provider and
 * model, with where it came from. The rows are not collapsed here — the same
 * model priced through two providers, or a negotiated rate beside a list
 * price, are different numbers, and matchModelPrice chooses between them.
 */
export async function loadModelPrices(tenantId: string): Promise<ModelPrice[]> {
	if (!isValidTenantId(tenantId)) {
		throw new Error("Refusing to load prices without a tenant.");
	}
	const read = (tiered: boolean) => connectorDataCollector({ query: modelPricesQuery(tiered) }, "query", tenantId);
	let { data, err } = await read(true);
	// A tenant whose tiered-price migration has not run yet still prices at
	// the base rates rather than not at all.
	if (err) ({ data, err } = await read(false));
	if (err || !Array.isArray(data)) return [];
	return data.map((row) => modelPriceFromRow(row as Record<string, unknown>));
}

/** Columns added by add-provider-models-tiered-prices. */
const TIERED_PRICE_COLUMNS = `
				cache_creation_1h_price_per_m_token AS cache_write_1h,
				long_context_threshold_tokens AS lc_threshold,
				long_context_input_price_per_m_token AS lc_input,
				long_context_output_price_per_m_token AS lc_output,
				long_context_cache_read_price_per_m_token AS lc_cache_read,
				long_context_cache_creation_price_per_m_token AS lc_cache_write,`;

function modelPricesQuery(tiered: boolean): string {
	return `
			SELECT
				provider,
				model_id,
				input_price_per_m_token AS input,
				output_price_per_m_token AS output,
				cache_read_price_per_m_token AS cache_read,
				cache_creation_price_per_m_token AS cache_write,${tiered ? TIERED_PRICE_COLUMNS : ""}
				price_source,
				overridden_at,
				toString(updated_at) AS updated_at
			FROM ${SHIELD360_PROVIDER_MODELS_TABLE_NAME}
			WHERE input_price_per_m_token > 0 OR output_price_per_m_token > 0`;
}

/** A price-table row as a ModelPrice. */
export function modelPriceFromRow(r: Record<string, unknown>): ModelPrice {
	const price: ModelPrice = {
		modelId: String(r.model_id ?? ""),
		provider: String(r.provider ?? ""),
		input: Number(r.input) || 0,
		output: Number(r.output) || 0,
		cacheRead: Number(r.cache_read) || 0,
		cacheWrite: Number(r.cache_write) || 0,
		cacheWrite1h: Number(r.cache_write_1h) || 0,
		source: priceSourceOf(r.price_source),
		overridden: Boolean(r.overridden_at),
		updatedAt: r.updated_at ? String(r.updated_at) : undefined,
	};
	const threshold = Number(r.lc_threshold) || 0;
	const lcInput = Number(r.lc_input) || 0;
	const lcOutput = Number(r.lc_output) || 0;
	if (threshold > 0 && (lcInput > 0 || lcOutput > 0)) {
		price.longContext = {
			threshold,
			input: lcInput,
			output: lcOutput,
			cacheRead: Number(r.lc_cache_read) || 0,
			cacheWrite: Number(r.lc_cache_write) || 0,
		};
	}
	return price;
}

/**
 * The provider a span or tool reports, in the price table's terms.
 *
 * Telemetry names providers loosely — "google_genai", "aws.bedrock" — while the
 * table uses one name per provider. Unknown names pass through unchanged, and
 * a name that matches no row simply does not narrow the choice.
 */
const PROVIDER_HINTS: Record<string, string> = {
	google_genai: "google",
	google_ai: "google",
	gemini: "google",
	vertexai: "vertex_ai",
	"vertex.ai": "vertex_ai",
	"aws.bedrock": "bedrock",
	aws_bedrock: "bedrock",
	"amazon.bedrock": "bedrock",
	azure_ai: "azure",
	"azure.ai": "azure",
	fireworks_ai: "fireworks",
	together_ai: "together",
};

export function normalizeProviderHint(provider: string | undefined): string {
	const lower = (provider || "").toLowerCase().trim();
	return PROVIDER_HINTS[lower] ?? lower;
}

/**
 * Between two rows that price the same model, which one to bill with.
 *
 * A row a person overrode is a negotiated rate and always wins. Then the
 * source, best first: manual, gateway, list, seed. Then the most recently
 * changed. Never the higher or lower price: a rate is what the customer pays,
 * not what looks safest.
 */
export function preferPrice(a: ModelPrice, b: ModelPrice): number {
	if (Boolean(a.overridden) !== Boolean(b.overridden)) return a.overridden ? -1 : 1;
	const rank = rankOf(b.source) - rankOf(a.source);
	if (rank !== 0) return rank;
	return (b.updatedAt || "").localeCompare(a.updatedAt || "");
}

function best(candidates: ModelPrice[], provider?: string): ModelPrice | null {
	if (!candidates.length) return null;
	const hint = normalizeProviderHint(provider);
	const fromProvider = hint ? candidates.filter((c) => normalizeProviderHint(c.provider) === hint) : [];
	const pool = fromProvider.length ? fromProvider : candidates;
	return [...pool].sort(preferPrice)[0];
}

/**
 * Finds the best price for a reported model.
 *
 * Exact first. Failing that, a priced row of the same family *and the same
 * version* that differs only in a suffix the normaliser does not strip. A
 * different version is never borrowed: Claude Opus 5.5 costs less than Opus 5
 * and Sonnet 5 less than Sonnet 4.6, so "the newest priced model of the
 * family" priced new releases at an older generation's rate without anyone
 * seeing it. A model with no price of its own is unpriced, reported as such
 * and left out of totals, until a row for it exists.
 */
export function matchModelPrice(model: string, prices: ModelPrice[], provider?: string): PriceMatch {
	const wanted = normalizeModelId(model);
	if (!wanted) return { price: null, basis: "unpriced" };

	const exact = best(
		prices.filter((price) => normalizeModelId(price.modelId) === wanted),
		provider
	);
	if (exact) return { price: exact, basis: "exact" };

	const { family, version } = modelFamily(model);
	if (!family) return { price: null, basis: "unpriced" };

	// Only an unversioned name ("claude-opus") may take the newest priced
	// version of its family; a versioned one takes its own version or nothing.
	let newest: number[] | null = null;
	let candidates: ModelPrice[] = [];
	for (const price of prices) {
		const candidate = modelFamily(price.modelId);
		if (candidate.family !== family) continue;
		if (version.length && compareVersions(candidate.version, version) !== 0) continue;
		const order = newest ? compareVersions(candidate.version, newest) : 1;
		if (order > 0) {
			newest = candidate.version;
			candidates = [price];
		} else if (order === 0) {
			candidates.push(price);
		}
	}
	const chosen = best(candidates, provider);
	if (chosen) {
		return { price: chosen, basis: "family", matchedModel: chosen.modelId };
	}
	return { price: null, basis: "unpriced" };
}

/**
 * The provider a tool talks to, for deciding whether reported input tokens
 * already include cached ones.
 */
export function providerForTool(tool: string): string {
	const normalized = (tool || "").toLowerCase();
	if (normalized.includes("claude") || normalized.includes("anthropic")) {
		return "anthropic";
	}
	if (normalized.includes("codex") || normalized.includes("openai")) {
		return "openai";
	}
	if (normalized.includes("gemini") || normalized.includes("google")) {
		return "google";
	}
	// Cursor and anything else can front several providers; the token counts
	// themselves then decide (see promptTokensIncludeCache).
	return normalized;
}
