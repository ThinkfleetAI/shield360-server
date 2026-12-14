/**
 * @jest-environment node
 */
import {
	CORE_PROVIDERS,
	mapLiteLLM,
	normaliseProvider,
	type LiteLLMEntry,
} from "@/lib/platform/providers/litellm";

// A slice of LiteLLM's real file, shaped as it ships: per-token prices, its
// own provider names, and the occasional provider-prefixed key.
const FIXTURE: Record<string, LiteLLMEntry> = {
	sample_spec: { mode: "chat", input_cost_per_token: 0.000001 },
	"gpt-4o": {
		litellm_provider: "openai",
		mode: "chat",
		input_cost_per_token: 0.0000025,
		output_cost_per_token: 0.00001,
		cache_read_input_token_cost: 0.00000125,
		max_input_tokens: 128000,
		max_tokens: 16384,
	},
	"openai/gpt-4o-mini": {
		litellm_provider: "openai",
		mode: "chat",
		input_cost_per_token: 0.00000015,
		output_cost_per_token: 0.0000006,
	},
	"claude-3-5-sonnet-20241022": {
		litellm_provider: "anthropic",
		mode: "chat",
		input_cost_per_token: 0.000003,
		output_cost_per_token: 0.000015,
		cache_creation_input_token_cost: 0.00000375,
		max_tokens: 8192,
	},
	"gemini-1.5-pro": {
		litellm_provider: "gemini",
		mode: "chat",
		input_cost_per_token: 0.00000125,
		output_cost_per_token: 0.000005,
	},
	"accounts/fireworks/models/llama-v3": {
		litellm_provider: "fireworks_ai",
		mode: "chat",
		input_cost_per_token: 0.0000002,
		output_cost_per_token: 0.0000002,
	},
	"openrouter/anthropic/claude-3-opus": {
		litellm_provider: "openrouter",
		mode: "chat",
		input_cost_per_token: 0.000015,
		output_cost_per_token: 0.000075,
	},
	"text-embedding-3-small": {
		litellm_provider: "openai",
		mode: "embedding",
		input_cost_per_token: 0.00000002,
	},
	"whisper-1": { litellm_provider: "openai", mode: "audio_transcription", input_cost_per_token: 0.0001 },
	"some-free-model": { litellm_provider: "openai", mode: "chat", input_cost_per_token: 0, output_cost_per_token: 0 },
	"a-realtime-model": { litellm_provider: "openai", mode: "realtime", input_cost_per_token: 0.000005 },
	"dall-e-3": { litellm_provider: "openai", mode: "image_generation", input_cost_per_token: 0.00004 },
};

describe("turning LiteLLM's price list into model rows", () => {
	it("prices per million tokens, from LiteLLM's per token", () => {
		const { models } = mapLiteLLM(FIXTURE);
		const gpt4o = models.find((m) => m.model_id === "gpt-4o")!;
		expect(gpt4o.input_price_per_m_token).toBe(2.5);
		expect(gpt4o.output_price_per_m_token).toBe(10);
		expect(gpt4o.cache_read_price_per_m_token).toBe(1.25);
		expect(gpt4o.context_window).toBe(128000);
	});

	it("keeps cache creation pricing, which Anthropic bills separately", () => {
		const { models } = mapLiteLLM(FIXTURE);
		const sonnet = models.find((m) => m.model_id === "claude-3-5-sonnet-20241022")!;
		expect(sonnet.cache_creation_price_per_m_token).toBe(3.75);
		// max_input_tokens absent: falls back to max_tokens.
		expect(sonnet.context_window).toBe(8192);
	});

	it("drops a provider prefix from the key when it names that provider", () => {
		const { models } = mapLiteLLM(FIXTURE);
		expect(models.map((m) => m.model_id)).toContain("gpt-4o-mini");
		expect(models.map((m) => m.model_id)).not.toContain("openai/gpt-4o-mini");
	});

	it("keeps a slash in an id the provider itself expects", () => {
		const { models } = mapLiteLLM(FIXTURE);
		expect(models.map((m) => m.model_id)).toContain("accounts/fireworks/models/llama-v3");
	});

	it("folds LiteLLM's provider names into ours where they mean the same thing", () => {
		expect(normaliseProvider("gemini")).toBe("google");
		expect(normaliseProvider("fireworks_ai")).toBe("fireworks");
		expect(normaliseProvider("together_ai")).toBe("together");
		expect(normaliseProvider("OpenAI")).toBe("openai");
		expect(normaliseProvider(undefined)).toBeNull();
		const { models } = mapLiteLLM(FIXTURE);
		expect(models.find((m) => m.model_id === "gemini-1.5-pro")!.provider).toBe("google");
	});

	it("stays within the providers we attribute spend to by default", () => {
		const { models, providers } = mapLiteLLM(FIXTURE);
		expect(providers.every((p) => CORE_PROVIDERS.has(p))).toBe(true);
		expect(models.map((m) => m.model_id)).not.toContain("openrouter/anthropic/claude-3-opus");
	});

	it("imports every provider when asked for all", () => {
		const { providers } = mapLiteLLM(FIXTURE, "all");
		expect(providers).toContain("openrouter");
	});

	it("maps modes onto model types and leaves the rest out", () => {
		const { models } = mapLiteLLM(FIXTURE);
		const type = (id: string) => models.find((m) => m.model_id === id)?.model_type;
		expect(type("text-embedding-3-small")).toBe("embedding");
		expect(type("whisper-1")).toBe("audio");
		expect(type("dall-e-3")).toBe("image");
		// Realtime is not priced per token in a way this table can hold.
		expect(type("a-realtime-model")).toBeUndefined();
	});

	it("skips the sample spec, unpriced models and duplicates, and counts them", () => {
		const { models, skipped } = mapLiteLLM(FIXTURE);
		expect(models.map((m) => m.model_id)).not.toContain("some-free-model");
		expect(models.map((m) => m.model_id)).not.toContain("sample_spec");
		// openrouter (scope), free model, realtime — at least three.
		expect(skipped).toBeGreaterThanOrEqual(3);
	});

	// Field names as LiteLLM's file carries them (checked against
	// model_prices_and_context_window.json, 2026-10-13).
	it("maps one-hour cache writes and the long-context tier", () => {
		const { models } = mapLiteLLM({
			"claude-opus-5-5": {
				litellm_provider: "anthropic",
				mode: "chat",
				input_cost_per_token: 4e-6,
				output_cost_per_token: 2e-5,
				cache_read_input_token_cost: 2e-7,
				cache_creation_input_token_cost: 5e-6,
				cache_creation_input_token_cost_above_1hr: 8e-6,
			},
			"gpt-5.6-sol": {
				litellm_provider: "openai",
				mode: "chat",
				input_cost_per_token: 4e-6,
				output_cost_per_token: 2e-5,
				cache_read_input_token_cost: 4e-7,
				cache_creation_input_token_cost: 5e-6,
				input_cost_per_token_above_272k_tokens: 8e-6,
				output_cost_per_token_above_272k_tokens: 3e-5,
				cache_read_input_token_cost_above_272k_tokens: 8e-7,
				cache_creation_input_token_cost_above_272k_tokens: 1e-5,
			},
			"claude-haiku-5-5": {
				litellm_provider: "anthropic",
				mode: "chat",
				input_cost_per_token: 1e-7,
				output_cost_per_token: 5e-7,
				input_cost_per_token_above_100k_tokens: 5e-7,
				output_cost_per_token_above_100k_tokens: 2.5e-6,
			},
		});
		const by = Object.fromEntries(models.map((m) => [m.model_id, m]));
		expect(by["claude-opus-5-5"]).toMatchObject({
			cache_creation_price_per_m_token: 5,
			cache_creation_1h_price_per_m_token: 8,
			long_context_threshold_tokens: 0,
		});
		expect(by["gpt-5.6-sol"]).toMatchObject({
			input_price_per_m_token: 4,
			long_context_threshold_tokens: 272000,
			long_context_input_price_per_m_token: 8,
			long_context_output_price_per_m_token: 30,
			long_context_cache_read_price_per_m_token: 0.8,
			long_context_cache_creation_price_per_m_token: 10,
		});
		expect(by["claude-haiku-5-5"]).toMatchObject({
			long_context_threshold_tokens: 100000,
			long_context_input_price_per_m_token: 0.5,
			long_context_output_price_per_m_token: 2.5,
		});
	});

	it("produces rows shaped for shield360_provider_models", () => {
		const { models } = mapLiteLLM(FIXTURE);
		for (const row of models) {
			expect(Object.keys(row).sort()).toEqual(
				[
					"cache_creation_price_per_m_token",
					"cache_creation_1h_price_per_m_token",
					"cache_read_price_per_m_token",
					"capabilities",
					"long_context_cache_creation_price_per_m_token",
					"long_context_cache_read_price_per_m_token",
					"long_context_input_price_per_m_token",
					"long_context_output_price_per_m_token",
					"long_context_threshold_tokens",
					"context_window",
					"display_name",
					"input_price_per_m_token",
					"is_default",
					"model_id",
					"model_type",
					"output_price_per_m_token",
					"price_source",
					"provider",
				].sort()
			);
			expect(row.is_default).toBe(false);
		}
	});
});
