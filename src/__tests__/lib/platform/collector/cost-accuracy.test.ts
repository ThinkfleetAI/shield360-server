/**
 * @jest-environment node
 *
 * Cost accuracy against the vendors' own price lists, as reconciled on
 * 2026-10-13 against a month of real Claude Code and Codex logs:
 *
 *   - one-hour cache writes bill at 2x input, not the five-minute 1.25x;
 *   - OpenAI's GPT-5 family bills a request over 272K prompt tokens at its
 *     long-context rates, per request, not per group;
 *   - Claude 5.x, Fable and GPT-5.6 have rows of their own at the official
 *     prices, and the seed table agrees with the SDK/collector price file.
 */
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(), connectorDataCollector: jest.fn() }));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));

import fs from "fs";
import path from "path";
import {
	LONG_CONTEXT_THRESHOLDS,
	longContextColumns,
	priceGroup,
	promptTokensOf,
	withLongContextOfRecord,
	type UsageRow,
} from "@/lib/platform/collector/cost";
import { matchModelPrice, modelPriceFromRow, type ModelPrice } from "@/lib/platform/collector/pricing";
import { getChatModelCostPerM } from "@/lib/platform/pricing/chat-cost";
import { DEFAULT_MODELS_BY_PROVIDER, defaultModelRow } from "@/lib/platform/providers/default-models";
import { refreshUpdateQuery } from "@/lib/platform/providers/import-catalog";
import { planSeedRefresh } from "@/lib/platform/providers/seed-refresh";
import { COLLECTOR_SCHEMA } from "@/lib/platform/collector/schema";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";

describe("collector usage columns", () => {
	// Attribute names are a contract with cli/internal/collector/emit.go.
	it("stores the one-hour cache writes and the plan tier the collector reports", () => {
		const usageTable = COLLECTOR_SCHEMA.find((t) => t.table === COLLECTOR_TABLES.usage);
		const byName = Object.fromEntries((usageTable?.columns ?? []).map((c) => [c.name, c.attr]));
		expect(byName.cache_write_1h_tokens).toBe("gen_ai.usage.cache_creation_1h.input_tokens");
		expect(byName.plan_tier).toBe("shield360.tool.plan_tier");
	});
});

const seedPrices: ModelPrice[] = Object.entries(DEFAULT_MODELS_BY_PROVIDER).flatMap(([provider, models]) =>
	models.map((m) => {
		const r = defaultModelRow(provider, m);
		return modelPriceFromRow({
			provider: r.provider,
			model_id: r.model_id,
			input: r.input_price_per_m_token,
			output: r.output_price_per_m_token,
			cache_read: r.cache_read_price_per_m_token,
			cache_write: r.cache_creation_price_per_m_token,
			cache_write_1h: r.cache_creation_1h_price_per_m_token,
			lc_threshold: r.long_context_threshold_tokens,
			lc_input: r.long_context_input_price_per_m_token,
			lc_output: r.long_context_output_price_per_m_token,
			lc_cache_read: r.long_context_cache_read_price_per_m_token,
			lc_cache_write: r.long_context_cache_creation_price_per_m_token,
			price_source: "seed",
		});
	})
);

const usage = (over: Partial<Record<keyof UsageRow, unknown>>): UsageRow => ({
	tool: "claude-code",
	responses: 1,
	input_tokens: 0,
	output_tokens: 0,
	cache_read_tokens: 0,
	cache_write_tokens: 0,
	cache_write_1h_tokens: 0,
	...over,
});

describe("one-hour cache writes", () => {
	it("prices the one-hour part of cache writes at its own rate", () => {
		const cost = getChatModelCostPerM(
			{ inputPricePerMToken: 4, outputPricePerMToken: 20, cacheCreationPricePerMToken: 5, cacheCreation1hPricePerMToken: 8 },
			{ promptTokens: 0, completionTokens: 0, cacheCreationTokens: 1_000_000, cacheCreation1hTokens: 400_000 }
		);
		expect(cost).toBeCloseTo(0.6 * 5 + 0.4 * 8, 9);
	});

	it("falls back to the five-minute rate when no one-hour price exists", () => {
		const cost = getChatModelCostPerM(
			{ inputPricePerMToken: 4, outputPricePerMToken: 20, cacheCreationPricePerMToken: 5 },
			{ promptTokens: 0, completionTokens: 0, cacheCreationTokens: 1_000_000, cacheCreation1hTokens: 1_000_000 }
		);
		expect(cost).toBeCloseTo(5, 9);
	});

	it("prices a Claude Opus 5.5 group at 4/5/8/0.20/20 per million", () => {
		const priced = priceGroup(
			usage({
				model: "claude-opus-5-5",
				input_tokens: 1_000_000,
				output_tokens: 1_000_000,
				cache_read_tokens: 10_000_000,
				cache_write_tokens: 3_000_000,
				cache_write_1h_tokens: 1_000_000,
			}),
			seedPrices
		);
		expect(priced.priceBasis).toBe("exact");
		expect(priced.apiEquivalentCost).toBeCloseTo(4 + 20 + 10 * 0.2 + 2 * 5 + 1 * 8, 6);
	});

	it("treats rows written before the split as all five-minute writes", () => {
		const priced = priceGroup(usage({ model: "claude-opus-5", cache_write_tokens: 1_000_000, cache_write_1h_tokens: undefined }), seedPrices);
		expect(priced.apiEquivalentCost).toBeCloseTo(6.25, 6);
	});
});

describe("long-context prices", () => {
	it("applies GPT-5.5's long-context rates to the requests over 272K only", () => {
		const short = withLongContextOfRecord(
			usage({ tool: "codex", model: "gpt-5.5", input_tokens: 200_000, cache_read_tokens: 100_000, output_tokens: 1_000 })
		);
		const long = withLongContextOfRecord(
			usage({ tool: "codex", model: "gpt-5.5", input_tokens: 300_000, cache_read_tokens: 100_000, output_tokens: 1_000 })
		);
		const shortCost = (100_000 * 5 + 100_000 * 0.5 + 1_000 * 30) / 1e6;
		const longCost = (200_000 * 10 + 100_000 * 1 + 1_000 * 45) / 1e6;
		expect(priceGroup(short, seedPrices).apiEquivalentCost).toBeCloseTo(shortCost, 9);
		expect(priceGroup(long, seedPrices).apiEquivalentCost).toBeCloseTo(longCost, 9);

		// The same two responses as one group, with the sums SQL produces.
		const group: UsageRow = { ...usage({ tool: "codex", model: "gpt-5.5", responses: 2 }) };
		for (const field of ["input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens", "cache_write_1h_tokens"] as const) {
			group[field] = Number(short[field] ?? 0) + Number(long[field] ?? 0);
			for (const t of LONG_CONTEXT_THRESHOLDS) {
				group[`lc${t}_${field}`] = Number(short[`lc${t}_${field}`] ?? 0) + Number(long[`lc${t}_${field}`] ?? 0);
			}
		}
		expect(priceGroup(group, seedPrices).apiEquivalentCost).toBeCloseTo(shortCost + longCost, 9);
	});

	it("counts the prompt the way each vendor reports input", () => {
		// OpenAI's input already includes cached tokens; Anthropic's does not.
		expect(promptTokensOf("codex", 300_000, 250_000, 0)).toBe(300_000);
		expect(promptTokensOf("claude-code", 10, 250_000, 30_000)).toBe(280_010);
	});

	it("reads the per-threshold sums in the usage query", () => {
		const sql = longContextColumns();
		for (const t of LONG_CONTEXT_THRESHOLDS) expect(sql).toContain(`AS lc${t}_input_tokens`);
		expect(sql).toContain("sumIf(cache_write_1h_tokens");
	});

	it("leaves a group without per-threshold sums at the base rates", () => {
		const priced = priceGroup(usage({ tool: "codex", model: "gpt-5.5", input_tokens: 400_000 }), seedPrices);
		expect(priced.apiEquivalentCost).toBeCloseTo(2, 9);
	});
});

describe("current models have rows of their own", () => {
	// $ per million: input, 5m write, 1h write, cache hit, output.
	// platform.claude.com/docs/en/about-claude/pricing, 2026-10-13.
	const claude: Record<string, [number, number, number, number, number]> = {
		"claude-opus-5-5": [4, 5, 8, 0.2, 20],
		"claude-opus-5": [5, 6.25, 10, 0.5, 25],
		"claude-opus-4-8": [5, 6.25, 10, 0.5, 25],
		"claude-fable-5-1": [10, 12.5, 20, 0.25, 50],
		"claude-sonnet-5-5": [2, 2.5, 4, 0.1, 10],
		"claude-sonnet-5": [2, 2.5, 4, 0.2, 10],
		"claude-haiku-4-5-20251001": [1, 1.25, 2, 0.1, 5],
	};
	it.each(Object.entries(claude))("%s at the official prices, matched exactly", (model, [input, w5, w1, read, output]) => {
		const match = matchModelPrice(model, seedPrices, "anthropic");
		expect(match.basis).toBe("exact");
		expect(match.price).toMatchObject({ input, cacheWrite: w5, cacheWrite1h: w1, cacheRead: read, output });
	});

	// developers.openai.com/api/docs/pricing, 2026-10-13: input, cached input, cache write, output.
	const openai: Record<string, [number, number, number, number]> = {
		"gpt-5.5": [5, 0.5, 0, 30],
		"gpt-5.6-sol": [4, 0.4, 5, 20],
	};
	it.each(Object.entries(openai))("%s at the official prices, matched exactly", (model, [input, read, write, output]) => {
		const match = matchModelPrice(model, seedPrices, "openai");
		expect(match.basis).toBe("exact");
		expect(match.price).toMatchObject({ input, cacheRead: read, cacheWrite: write, output });
		expect(match.price?.longContext?.threshold).toBe(272000);
	});

	it("leaves a model nobody priced unpriced, never at $0 or a neighbor's rate", () => {
		expect(priceGroup(usage({ tool: "codex", model: "codex-auto-review", input_tokens: 1000 }), seedPrices).priceBasis).toBe(
			"unpriced"
		);
		expect(matchModelPrice("claude-opus-6", seedPrices).basis).toBe("unpriced");
	});
});

describe("the seed table agrees with assets/pricing.json", () => {
	// The price file the SDKs, the hook and the enrich processor read, in $ per 1K tokens.
	const file = JSON.parse(
		fs.readFileSync(path.resolve(__dirname, "../../../../../../../assets/pricing.json"), "utf8")
	) as { chat: Record<string, Record<string, number>> };
	const shared = Object.entries(DEFAULT_MODELS_BY_PROVIDER)
		.filter(([provider]) => provider === "anthropic" || provider === "openai")
		.flatMap(([provider, models]) => models.map((m) => defaultModelRow(provider, m)))
		.filter((row) => /^(claude-(opus|sonnet|haiku|fable)-[45]|gpt-5)/.test(row.model_id) && file.chat[row.model_id]);

	it("covers the current models", () => {
		const ids = shared.map((row) => row.model_id);
		for (const id of ["claude-opus-5-5", "claude-sonnet-5", "claude-fable-5-1", "gpt-5.5", "gpt-5.6-sol"]) {
			expect(ids).toContain(id);
		}
	});

	it.each(shared.map((row) => [row.model_id, row] as const))("%s has the same prices in both", (id, row) => {
		const entry = file.chat[id];
		const perM = (v: number | undefined) => Math.round((v ?? 0) * 1000 * 1e6) / 1e6;
		expect(row.input_price_per_m_token).toBeCloseTo(perM(entry.promptPrice), 6);
		expect(row.output_price_per_m_token).toBeCloseTo(perM(entry.completionPrice), 6);
		expect(row.cache_read_price_per_m_token).toBeCloseTo(perM(entry.cacheReadPrice), 6);
		expect(row.cache_creation_price_per_m_token).toBeCloseTo(perM(entry.cacheCreationPrice), 6);
		expect(row.cache_creation_1h_price_per_m_token).toBeCloseTo(perM(entry.cacheCreation1hPrice), 6);
		expect(row.long_context_threshold_tokens).toBe(entry.longContextThreshold ?? 0);
		expect(row.long_context_input_price_per_m_token).toBeCloseTo(perM(entry.longContextPromptPrice), 6);
		expect(row.long_context_output_price_per_m_token).toBeCloseTo(perM(entry.longContextCompletionPrice), 6);
	});
});

describe("bringing an existing tenant's seed up to date", () => {
	it("adds missing defaults and refreshes only untouched seed rows", () => {
		const { insert, update } = planSeedRefresh([
			{ provider: "anthropic", model_id: "claude-opus-4-7", price_source: "seed", overridden_at: null },
			{ provider: "anthropic", model_id: "claude-opus-4-6", price_source: "seed", overridden_at: "2026-09-01 00:00:00" },
			{ provider: "anthropic", model_id: "claude-sonnet-4-6", price_source: "litellm", overridden_at: null },
			{ provider: "anthropic", model_id: "claude-sonnet-4-5", price_source: "manual", overridden_at: null },
		]);
		const ids = (rows: { model_id: string }[]) => rows.map((r) => r.model_id);
		expect(ids(insert)).toEqual(expect.arrayContaining(["claude-opus-5-5", "claude-fable-5-1", "gpt-5.6-sol"]));
		expect(ids(update)).toEqual(["claude-opus-4-7"]);
		expect(ids(insert)).not.toEqual(expect.arrayContaining(["claude-opus-4-6", "claude-sonnet-4-6", "claude-sonnet-4-5"]));
		expect(insert.every((r) => r.price_source === "seed" && r.is_default)).toBe(true);
		expect(insert.find((r) => r.model_id === "claude-opus-5-5")?.cache_creation_1h_price_per_m_token).toBe(8);
		// Older Anthropic seeds get the 2x-input one-hour rate.
		expect(update[0].cache_creation_1h_price_per_m_token).toBe(10);
	});

	it("updates seed rows only, never overridden ones, and writes the tiered prices", () => {
		const sql = refreshUpdateQuery(planSeedRefresh([]).insert.slice(0, 2), new Set(["seed"]));
		expect(sql).toContain("price_source IN ('seed')");
		expect(sql).toContain("overridden_at IS NULL");
		expect(sql).toContain("cache_creation_1h_price_per_m_token = multiIf(");
		expect(sql).toContain("long_context_input_price_per_m_token = multiIf(");
	});
});
