// The price matcher lives beside the price loader, which reaches the session stack.
jest.mock("@/lib/platform/common", () => ({ connectorDataCollector: jest.fn() }));

import type { ModelPrice } from "@/lib/platform/collector/pricing";
import {
	cheaperSibling,
	detectNoPromptCache,
	detectOversizedModel,
	detectPromptBloat,
	detectRedundant,
	detectRetries,
	detectWaste,
	mergeByOperation,
	monthlyFactor,
	pricePerToken,
	totalSavings,
} from "@/lib/platform/cost-of-code/detectors";
import type { CodePath, RedundantGroupRow, RetryGroupRow, WasteFinding } from "@/lib/platform/cost-of-code/types";


function path(overrides: Partial<CodePath> = {}): CodePath {
	return {
		service: "shop-api",
		entry: "POST /checkout",
		entryKind: "route",
		operation: "chat gpt-4o",
		codeFunction: "",
		codeFile: "",
		model: "gpt-4o",
		provider: "openai",
		calls: 100,
		traces: 100,
		errors: 0,
		toolCalls: 0,
		cost: 10,
		inputTokens: 300_000,
		outputTokens: 10_000,
		cacheReadTokens: 0,
		cachedCalls: 0,
		inputP05: 500,
		inputP50: 3000,
		outputP90: 200,
		callsFirst: 50,
		callsSecond: 50,
		inputAvgFirst: 3000,
		inputAvgSecond: 3000,
		outputAvgFirst: 100,
		outputAvgSecond: 100,
		costWithVersion: 0,
		versions: 0,
		repository: "",
		revision: "",
		codeLine: 0,
		example: { traceId: "t1", spanId: "s1" },
		...overrides,
	};
}

const PRICES: ModelPrice[] = [
	{ modelId: "gpt-4o", provider: "openai", input: 2.5, output: 10, cacheRead: 1.25, cacheWrite: 0 },
	{ modelId: "gpt-4o-mini", provider: "openai", input: 0.15, output: 0.6, cacheRead: 0.075, cacheWrite: 0 },
	{ modelId: "text-embedding-3-small", provider: "openai", input: 0.02, output: 0.02, cacheRead: 0, cacheWrite: 0 },
	{ modelId: "claude-sonnet-4-5", provider: "anthropic", input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
	{ modelId: "claude-haiku-4-5", provider: "anthropic", input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25 },
];

function retryRow(overrides: Partial<RetryGroupRow> = {}): RetryGroupRow {
	return { service: "shop-api", operation: "messages", model: "claude-sonnet-4-5", provider: "anthropic", groups: 50, attempts: 100, failed: 50, failedCost: 0.1, cost: 0.55, maxAttempts: 2, examples: [{ traceId: "t", spanId: "s" }], ...overrides };
}

function redundantRow(overrides: Partial<RedundantGroupRow> = {}): RedundantGroupRow {
	return { service: "shop-api", operation: "chat gpt-4o", model: "gpt-4o", provider: "openai", groups: 200, calls: 400, extraCalls: 200, cost: 3, wastedCost: 1.5, contentMatchedGroups: 0, examples: [{ traceId: "t", spanId: "s" }], ...overrides };
}

describe("monthlyFactor", () => {
	it("scales a window to thirty days", () => {
		expect(monthlyFactor(30)).toBe(1);
		expect(monthlyFactor(7)).toBeCloseTo(30 / 7);
		expect(monthlyFactor(0)).toBe(0);
	});
});

describe("pricePerToken", () => {
	it("uses the price table when it has the model", () => {
		expect(pricePerToken(path(), PRICES)).toEqual({ input: 2.5e-6, output: 10e-6, cacheRead: 1.25e-6, basis: "exact" });
	});
	it("falls back to the path's recorded cost per token, labeled blended", () => {
		const p = pricePerToken(path({ model: "unknown-model", cost: 3.1, inputTokens: 300_000, outputTokens: 10_000 }), PRICES);
		expect(p?.basis).toBe("blended");
		expect(p?.input).toBeCloseTo(1e-5);
	});
	it("gives nothing when there is neither a price nor a recorded cost", () => {
		expect(pricePerToken(path({ model: "unknown-model", cost: 0 }), [])).toBeNull();
	});
});

describe("detectRetries", () => {
	it("reports what failed attempts cost, a month", () => {
		const [f] = detectRetries([retryRow({ failedCost: 3, failed: 4 })], 30);
		expect(f).toMatchObject({ detector: "retries", windowWaste: 3, monthlyLow: 3, monthlyHigh: 3, confidence: "high", priceBasis: "recorded" });
		expect(f.metrics).toMatchObject({ failed: 4, groups: 50, maxAttempts: 2 });
	});
	it("still reports many failed attempts that recorded little cost", () => {
		const [f] = detectRetries([retryRow({ failedCost: 0.1, failed: 50 })], 7);
		expect(f.monthlyHigh).toBe(0.43);
	});
	it("ignores a handful of free failures", () => {
		expect(detectRetries([retryRow({ failedCost: 0, failed: 3 })], 7)).toEqual([]);
	});
});

describe("detectRedundant", () => {
	it("takes half as certain when matched on prompt size only", () => {
		const [f] = detectRedundant([redundantRow()], 30);
		expect(f).toMatchObject({ detector: "redundant_calls", monthlyLow: 0.75, monthlyHigh: 1.5, confidence: "medium" });
		expect(f.metrics.contentMatched).toBe(0);
	});
	it("is near certain when matched on prompt content", () => {
		const [f] = detectRedundant([redundantRow({ contentMatchedGroups: 150 })], 30);
		expect(f).toMatchObject({ monthlyLow: 1.35, monthlyHigh: 1.5, confidence: "high" });
	});
	it("needs more than one extra call and a saving worth having", () => {
		expect(detectRedundant([redundantRow({ extraCalls: 1 })], 30)).toEqual([]);
		expect(detectRedundant([redundantRow({ wastedCost: 0.2 })], 30)).toEqual([]);
	});
});

describe("detectNoPromptCache", () => {
	const anthropic = path({ provider: "anthropic", model: "claude-sonnet-4-5", operation: "messages", inputP05: 2000, calls: 100 });

	it("prices the uncached floor at the cache discount", () => {
		const [f] = detectNoPromptCache([anthropic], PRICES, 1);
		// 100 calls × 2000 tokens × $3/M × (1 − 0.1), a day scaled to thirty.
		expect(f.windowWaste).toBe(0.54);
		expect(f).toMatchObject({ monthlyLow: 8.1, monthlyHigh: 16.2, confidence: "medium", priceBasis: "exact" });
		expect(f.metrics).toMatchObject({ prefixTokens: 2000, automatic: 0 });
	});
	it("marks automatic-caching providers so the advice is about a changing prefix", () => {
		const [f] = detectNoPromptCache([path({ inputP05: 2000 })], PRICES, 1);
		expect(f.metrics.automatic).toBe(1);
	});
	it("stays quiet below the cacheable size, when already caching, or for a provider without caching", () => {
		expect(detectNoPromptCache([{ ...anthropic, inputP05: 900 }], PRICES, 1)).toEqual([]);
		expect(detectNoPromptCache([{ ...anthropic, cachedCalls: 10 }], PRICES, 1)).toEqual([]);
		expect(detectNoPromptCache([{ ...anthropic, provider: "ollama" }], PRICES, 1)).toEqual([]);
		expect(detectNoPromptCache([{ ...anthropic, calls: 10 }], PRICES, 1)).toEqual([]);
	});
});

describe("detectPromptBloat", () => {
	const growing = path({ inputAvgFirst: 2000, inputAvgSecond: 3000 });

	it("prices the growth over the second half's calls", () => {
		const [f] = detectPromptBloat([growing], PRICES, 2);
		// 1000 extra tokens × 50 calls × $2.5/M, over one day scaled to thirty.
		expect(f.windowWaste).toBe(0.13);
		expect(f).toMatchObject({ monthlyLow: 1.88, monthlyHigh: 3.75, confidence: "medium" });
		expect(f.metrics).toMatchObject({ before: 2000, after: 3000, growth: 0.5 });
	});
	it("does not call it bloat when the answers grew with the prompt", () => {
		expect(detectPromptBloat([{ ...growing, outputAvgSecond: 200 }], PRICES, 2)).toEqual([]);
	});
	it("needs enough calls in both halves and real growth", () => {
		expect(detectPromptBloat([{ ...growing, callsFirst: 5 }], PRICES, 2)).toEqual([]);
		expect(detectPromptBloat([{ ...growing, inputAvgSecond: 2200 }], PRICES, 2)).toEqual([]);
	});
});

describe("cheaperSibling", () => {
	const gpt4o = PRICES[0];
	it("picks a small chat model from the same provider, not an embedding model", () => {
		expect(cheaperSibling(gpt4o, PRICES)?.modelId).toBe("gpt-4o-mini");
	});
	it("needs the small model to be several times cheaper", () => {
		expect(cheaperSibling(PRICES[3], PRICES)).toBeNull();
		expect(cheaperSibling(PRICES[3], PRICES, 2)?.modelId).toBe("claude-haiku-4-5");
	});
	it("prefers the strongest of several cheap models", () => {
		const prices: ModelPrice[] = [...PRICES, { modelId: "gpt-4.1-nano", provider: "openai", input: 0.1, output: 0.4, cacheRead: 0, cacheWrite: 0 }];
		expect(cheaperSibling(gpt4o, prices)?.modelId).toBe("gpt-4o-mini");
	});
});

describe("detectOversizedModel", () => {
	const short = path({ outputP90: 20, inputP50: 3000, outputTokens: 2000 });

	it("prices the path at the small model and offers half as certain", () => {
		const [f] = detectOversizedModel([short], PRICES, 30);
		// $10 now; at mini prices 300k × 0.15 + 2k × 0.6 per million = $0.0462.
		expect(f).toMatchObject({ detector: "oversized_model", monthlyLow: 4.98, monthlyHigh: 9.95, priceBasis: "exact" });
		expect(f.metrics).toMatchObject({ alternative: "gpt-4o-mini", outputP90: 20 });
	});
	it("leaves long answers, long prompts, tool-choosing paths and small models alone", () => {
		expect(detectOversizedModel([{ ...short, outputP90: 400 }], PRICES, 30)).toEqual([]);
		expect(detectOversizedModel([{ ...short, inputP50: 20_000 }], PRICES, 30)).toEqual([]);
		expect(detectOversizedModel([{ ...short, toolCalls: 80 }], PRICES, 30)).toEqual([]);
		expect(detectOversizedModel([{ ...short, model: "gpt-4o-mini" }], PRICES, 30)).toEqual([]);
		expect(detectOversizedModel([short], [], 30)).toEqual([]);
	});
});

describe("mergeByOperation", () => {
	it("adds one operation's calls across requests and keeps the costliest request for the label", () => {
		const merged = mergeByOperation([
			path({ entry: "GET /a", cost: 4, calls: 40, inputP05: 800, example: { traceId: "a", spanId: "a" } }),
			path({ entry: "POST /b", cost: 6, calls: 60, inputP05: 1200, example: { traceId: "b", spanId: "b" } }),
			path({ operation: "other", cost: 1 }),
		]);
		expect(merged).toHaveLength(2);
		const op = merged.find((p) => p.operation === "chat gpt-4o")!;
		expect(op).toMatchObject({ calls: 100, cost: 10, inputP05: 800, entry: "POST /b", example: { traceId: "b", spanId: "b" } });
	});
});

describe("totalSavings", () => {
	const f = (path: string, low: number, high: number): WasteFinding => ({
		id: `${path}${low}`,
		detector: "prompt_bloat",
		service: "s",
		operation: path,
		model: "m",
		provider: "p",
		entry: "",
		windowWaste: 0,
		monthlyLow: low,
		monthlyHigh: high,
		confidence: "low",
		priceBasis: "exact",
		metrics: {},
		examples: [],
	});
	it("counts overlapping findings on one path once", () => {
		expect(totalSavings([f("a", 1, 5), f("a", 3, 4), f("b", 2, 2)])).toEqual({ monthlyLow: 5, monthlyHigh: 7 });
	});
});

describe("detectWaste", () => {
	it("runs every detector and sorts the largest saving first", () => {
		const findings = detectWaste({
			paths: [path({ outputP90: 20, outputTokens: 2000, inputAvgFirst: 2000, inputAvgSecond: 3000, inputP05: 2000 })],
			retries: [retryRow({ failedCost: 3, failed: 4 })],
			redundant: [redundantRow()],
			prices: PRICES,
			windowDays: 1,
		});
		expect(new Set(findings.map((x) => x.detector))).toEqual(new Set(["retries", "redundant_calls", "no_prompt_cache", "prompt_bloat", "oversized_model"]));
		for (let i = 1; i < findings.length; i++) expect(findings[i - 1].monthlyHigh).toBeGreaterThanOrEqual(findings[i].monthlyHigh);
	});
});
