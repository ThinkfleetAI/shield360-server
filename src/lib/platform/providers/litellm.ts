// LiteLLM's price list, as Shield360 model rows.
//
// LiteLLM (BerriAI, MIT licence) maintains the most complete public table of
// what each model costs — thousands of entries, kept current by the people who
// route traffic through it. We do not want to maintain that table by hand, so
// this reads theirs and turns it into rows for shield360_provider_models.
//
// Their file prices per token; our table prices per million tokens. Their
// provider names differ from ours in a few places (`fireworks_ai`, `gemini`);
// those are folded so a model lands under the provider Shield360 already
// reports spend against, rather than as a near-duplicate.
//
// Nothing here writes. It is a pure mapping so it can be tested against a
// fixture, and so the fetch — the one part that leaves the building — stays
// in the route where it is an explicit administrator action.

import type { PriceSource } from "@/lib/platform/providers/provenance";

export const LITELLM_PRICES_URL =
	"https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json";

/**
 * Where the price list is read from.
 *
 * LiteLLM's file on GitHub by default. A deployment that mirrors the list —
 * to review changes before they reach production, or because nothing here
 * may reach GitHub — names its copy in SHIELD360_MODEL_PRICES_URL, and the
 * gateway can be pointed at the same copy.
 */
export function pricesURL(env: Record<string, string | undefined> = process.env): string {
	const configured = env.SHIELD360_MODEL_PRICES_URL?.trim();
	return configured || LITELLM_PRICES_URL;
}

export type ImportScope = "core" | "all";

export type LiteLLMEntry = {
	litellm_provider?: string;
	mode?: string;
	input_cost_per_token?: number;
	output_cost_per_token?: number;
	cache_read_input_token_cost?: number;
	cache_creation_input_token_cost?: number;
	/** One-hour cache writes (Anthropic). */
	cache_creation_input_token_cost_above_1hr?: number;
	/** Long-context tiers, priced per request over the named prompt length. */
	input_cost_per_token_above_272k_tokens?: number;
	output_cost_per_token_above_272k_tokens?: number;
	cache_read_input_token_cost_above_272k_tokens?: number;
	cache_creation_input_token_cost_above_272k_tokens?: number;
	input_cost_per_token_above_200k_tokens?: number;
	output_cost_per_token_above_200k_tokens?: number;
	cache_read_input_token_cost_above_200k_tokens?: number;
	cache_creation_input_token_cost_above_200k_tokens?: number;
	input_cost_per_token_above_128k_tokens?: number;
	output_cost_per_token_above_128k_tokens?: number;
	input_cost_per_token_above_100k_tokens?: number;
	output_cost_per_token_above_100k_tokens?: number;
	cache_read_input_token_cost_above_100k_tokens?: number;
	cache_creation_input_token_cost_above_100k_tokens?: number;
	max_input_tokens?: number;
	max_tokens?: number;
};

export type ModelRow = {
	provider: string;
	model_id: string;
	display_name: string;
	model_type: string;
	context_window: number;
	input_price_per_m_token: number;
	output_price_per_m_token: number;
	cache_read_price_per_m_token: number;
	cache_creation_price_per_m_token: number;
	/** One-hour cache writes; 0 when the source has no separate price. */
	cache_creation_1h_price_per_m_token?: number;
	/** Prompt length over which the long_context_* prices apply; 0 for none. */
	long_context_threshold_tokens?: number;
	long_context_input_price_per_m_token?: number;
	long_context_output_price_per_m_token?: number;
	long_context_cache_read_price_per_m_token?: number;
	long_context_cache_creation_price_per_m_token?: number;
	capabilities: string[];
	is_default: boolean;
	/** Who put this price here; see provenance.ts. */
	price_source: PriceSource;
};

/**
 * LiteLLM's provider name → ours.
 *
 * Only where the two clearly mean the same thing. Vertex AI and Bedrock are
 * left as their own providers rather than folded into google/anthropic: the
 * same model priced differently through a different marketplace is a real
 * distinction for a cost report.
 */
const PROVIDER_ALIASES: Record<string, string> = {
	fireworks_ai: "fireworks",
	together_ai: "together",
	gemini: "google",
	azure_ai: "azure",
	bedrock_converse: "bedrock",
	"text-completion-openai": "openai",
	"text-completion-codestral": "mistral",
	codestral: "mistral",
};

/**
 * The providers Shield360 already attributes spend to. The default import
 * stays within them; "all" brings in every provider LiteLLM knows, which is
 * over a hundred and swamps the picker with gateways and resellers.
 */
export const CORE_PROVIDERS = new Set([
	"openai",
	"anthropic",
	"google",
	"azure",
	"bedrock",
	"groq",
	"xai",
	"cohere",
	"together",
	"fireworks",
	"mistral",
	"perplexity",
	"replicate",
	"huggingface",
	"deepseek",
	"minimax",
]);

/** LiteLLM `mode` → our model_type. Modes not listed are not priced per token. */
const MODEL_TYPES: Record<string, string> = {
	chat: "chat",
	responses: "chat",
	embedding: "embedding",
	image_generation: "image",
	audio_transcription: "audio",
	audio_speech: "audio",
};

export function normaliseProvider(name: string | undefined): string | null {
	if (!name) return null;
	const lower = name.toLowerCase();
	return PROVIDER_ALIASES[lower] ?? lower;
}

const perMillion = (perToken: number | undefined) =>
	perToken && perToken > 0 ? Math.round(perToken * 1_000_000 * 1_000_000) / 1_000_000 : 0;

/**
 * LiteLLM's long-context tier, if the entry has one: the lowest threshold it
 * prices (a request over it pays these rates on every token). Only standard
 * tier fields are read; batch, flex and priority variants are other products.
 */
export function longContextOf(entry: LiteLLMEntry): Pick<
	ModelRow,
	| "long_context_threshold_tokens"
	| "long_context_input_price_per_m_token"
	| "long_context_output_price_per_m_token"
	| "long_context_cache_read_price_per_m_token"
	| "long_context_cache_creation_price_per_m_token"
> {
	const tiers = [
		{
			threshold: 100_000,
			input: entry.input_cost_per_token_above_100k_tokens,
			output: entry.output_cost_per_token_above_100k_tokens,
			read: entry.cache_read_input_token_cost_above_100k_tokens,
			write: entry.cache_creation_input_token_cost_above_100k_tokens,
		},
		{
			threshold: 128_000,
			input: entry.input_cost_per_token_above_128k_tokens,
			output: entry.output_cost_per_token_above_128k_tokens,
			read: undefined,
			write: undefined,
		},
		{
			threshold: 200_000,
			input: entry.input_cost_per_token_above_200k_tokens,
			output: entry.output_cost_per_token_above_200k_tokens,
			read: entry.cache_read_input_token_cost_above_200k_tokens,
			write: entry.cache_creation_input_token_cost_above_200k_tokens,
		},
		{
			threshold: 272_000,
			input: entry.input_cost_per_token_above_272k_tokens,
			output: entry.output_cost_per_token_above_272k_tokens,
			read: entry.cache_read_input_token_cost_above_272k_tokens,
			write: entry.cache_creation_input_token_cost_above_272k_tokens,
		},
	];
	const tier = tiers.find((t) => perMillion(t.input) > 0 || perMillion(t.output) > 0);
	if (!tier) {
		return {
			long_context_threshold_tokens: 0,
			long_context_input_price_per_m_token: 0,
			long_context_output_price_per_m_token: 0,
			long_context_cache_read_price_per_m_token: 0,
			long_context_cache_creation_price_per_m_token: 0,
		};
	}
	return {
		long_context_threshold_tokens: tier.threshold,
		long_context_input_price_per_m_token: perMillion(tier.input),
		long_context_output_price_per_m_token: perMillion(tier.output),
		long_context_cache_read_price_per_m_token: perMillion(tier.read),
		long_context_cache_creation_price_per_m_token: perMillion(tier.write),
	};
}

/**
 * The model id as we would key it.
 *
 * LiteLLM keys some entries `openai/gpt-4o` or `azure/gpt-4o`. The provider is
 * already a column, so the prefix is dropped when it names that provider;
 * anything else with a slash (an OpenRouter path, a Bedrock ARN) is kept
 * whole, because that is the id the provider itself expects.
 */
function modelId(key: string, rawProvider: string | undefined): string {
	if (rawProvider && key.startsWith(`${rawProvider}/`)) return key.slice(rawProvider.length + 1);
	return key;
}

export function mapLiteLLM(
	json: Record<string, LiteLLMEntry>,
	scope: ImportScope = "core"
): { models: ModelRow[]; providers: string[]; skipped: number } {
	const models: ModelRow[] = [];
	const providers = new Set<string>();
	const seen = new Set<string>();
	let skipped = 0;

	for (const [key, entry] of Object.entries(json)) {
		if (key === "sample_spec" || !entry || typeof entry !== "object") continue;

		const provider = normaliseProvider(entry.litellm_provider);
		const type = MODEL_TYPES[entry.mode ?? ""];
		if (!provider || !type) {
			skipped += 1;
			continue;
		}
		if (scope === "core" && !CORE_PROVIDERS.has(provider)) {
			skipped += 1;
			continue;
		}

		const input = perMillion(entry.input_cost_per_token);
		const output = perMillion(entry.output_cost_per_token);
		// A row with no price at all values nothing and only clutters the list.
		if (input === 0 && output === 0) {
			skipped += 1;
			continue;
		}

		const id = modelId(key, entry.litellm_provider);
		const dedupe = `${provider}::${id}`;
		if (seen.has(dedupe)) {
			skipped += 1;
			continue;
		}
		seen.add(dedupe);
		providers.add(provider);

		models.push({
			provider,
			model_id: id,
			display_name: id,
			model_type: type,
			context_window: entry.max_input_tokens || entry.max_tokens || 4096,
			input_price_per_m_token: input,
			output_price_per_m_token: output,
			cache_read_price_per_m_token: perMillion(entry.cache_read_input_token_cost),
			cache_creation_price_per_m_token: perMillion(entry.cache_creation_input_token_cost),
			cache_creation_1h_price_per_m_token: perMillion(entry.cache_creation_input_token_cost_above_1hr),
			...longContextOf(entry),
			capabilities: [],
			is_default: false,
			price_source: "litellm",
		});
	}

	return { models, providers: Array.from(providers).sort(), skipped };
}
