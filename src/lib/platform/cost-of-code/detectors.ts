import { matchModelPrice, normalizeModelId, normalizeProviderHint, type ModelPrice } from "@/lib/platform/collector/pricing";
import type { CodePath, Confidence, DetectorId, RedundantGroupRow, RetryGroupRow, TraceRef, WasteFinding } from "./types";

// The waste detectors. Each one reads rows the queries already aggregated
// and says, per code path, what looks wasteful, what it cost in the window,
// and what fixing it might save a month.
//
// Estimates are ranges. The low end is what the data makes near certain, the
// high end what is possible if the fix works on every call. Nothing is
// stated more precisely than the data allows: a window's waste is scaled to
// thirty days, and token prices are the project's own price table where it
// has the model, the recorded cost per token where it does not.

export const DETECTOR_THRESHOLDS = {
	/** A finding saving less than this a month is not worth anyone's time. */
	minMonthlyUsd: 1,
	retries: {
		/** Failed attempts in the window before retries are worth a look even when they recorded no cost. */
		minFailedWithoutCost: 10,
	},
	redundant: {
		/** Prompts smaller than this are too often the same size by chance. */
		minInputTokens: 50,
		/** Identical calls further apart than this are more likely deliberate. */
		maxGapSeconds: 300,
		minExtraCalls: 2,
	},
	cache: {
		/** Below this the providers do not cache at all. */
		minPrefixTokens: 1024,
		minCalls: 50,
		/** A path that already reads from cache on more calls than this is caching. */
		maxCachedShare: 0.05,
	},
	bloat: {
		minCallsPerHalf: 30,
		/** Average prompt growth, second half of the window over the first. */
		minGrowth: 0.25,
		/** Output growing at more than this share of the prompt's growth means the work changed, not the padding. */
		maxOutputGrowthShare: 0.5,
	},
	oversized: {
		minCalls: 50,
		/** Answers this short rarely need the largest model. */
		maxOutputP90: 64,
		maxInputP50: 4000,
		/** Per million input tokens: what counts as a premium model. */
		minPremiumInputPerM: 2.5,
		/** The cheaper model must be at least this many times cheaper on input. */
		minPriceRatio: 5,
		/** Paths that mostly choose tools are agent decisions; short output there is not a small task. */
		maxToolCallShare: 0.5,
	},
} as const;

/** Providers that bill cached prompt prefixes for less. */
const CACHE_PROVIDERS = new Set(["anthropic", "openai", "azure", "google", "vertex_ai", "bedrock", "deepseek", "gemini"]);
/** Cached input as a share of the input price, where the price table does not say. */
const DEFAULT_CACHE_RATIO: Record<string, number> = { anthropic: 0.1, bedrock: 0.1, deepseek: 0.1, google: 0.25, vertex_ai: 0.25, gemini: 0.25 };
const FALLBACK_CACHE_RATIO = 0.5;

const SMALL_MODEL = /(mini|nano|haiku|flash|lite|small)/;
const NOT_A_CHAT_MODEL = /(embed|tts|whisper|image|dall|audio|realtime|moderation|transcri|search|instruct|rerank)/;

const round = (value: number) => Math.round(value * 100) / 100;
const positive = (value: number) => (Number.isFinite(value) && value > 0 ? value : 0);

/** Thirty days over the window's length: what a window's figure is a month. */
export function monthlyFactor(windowDays: number): number {
	return windowDays > 0 ? 30 / windowDays : 0;
}

export type PricePerToken = { input: number; output: number; cacheRead: number | null; basis: WasteFinding["priceBasis"] };

/**
 * What one token costs on a path: the price table's row for the model when
 * it has one, else the path's own recorded cost spread over its tokens (one
 * blended rate for input and output, which overstates input on chatty paths
 * and is labelled as such).
 */
export function pricePerToken(path: Pick<CodePath, "model" | "provider" | "cost" | "inputTokens" | "outputTokens">, prices: ModelPrice[]): PricePerToken | null {
	const match = prices.length ? matchModelPrice(path.model, prices, normalizeProviderHint(path.provider)) : { price: null, basis: "unpriced" as const };
	if (match.price && match.price.input > 0) {
		return {
			input: match.price.input / 1e6,
			output: match.price.output / 1e6,
			cacheRead: match.price.cacheRead > 0 ? match.price.cacheRead / 1e6 : null,
			basis: match.basis === "exact" ? "exact" : "family",
		};
	}
	const tokens = path.inputTokens + path.outputTokens;
	if (path.cost > 0 && tokens > 0) {
		const blended = path.cost / tokens;
		return { input: blended, output: blended, cacheRead: null, basis: "blended" };
	}
	return null;
}

function finding(
	detector: DetectorId,
	path: { service: string; operation: string; model: string; provider: string; entry?: string },
	values: {
		windowWaste: number;
		low: number;
		high: number;
		factor: number;
		confidence: Confidence;
		priceBasis: WasteFinding["priceBasis"];
		metrics: Record<string, number | string>;
		examples: TraceRef[];
	}
): WasteFinding {
	const low = round(positive(values.low) * values.factor);
	const high = round(Math.max(low, positive(values.high) * values.factor));
	const entry = path.entry || "";
	return {
		id: [detector, path.service, entry, path.operation, path.model].join("|"),
		detector,
		service: path.service,
		operation: path.operation,
		model: path.model,
		provider: path.provider,
		entry,
		windowWaste: round(positive(values.windowWaste)),
		monthlyLow: low,
		monthlyHigh: high,
		confidence: values.confidence,
		priceBasis: values.priceBasis,
		metrics: values.metrics,
		examples: values.examples.filter((e) => e.traceId && e.spanId).slice(0, 3),
	};
}

const exampleOf = (path: CodePath): TraceRef[] => (path.example ? [path.example] : []);

// ------------------------------------------------------------------ retries

/**
 * Retries: sibling attempts at the same call where one failed. The money is
 * what failed attempts recorded (a timeout mid-stream is billed; a rate-limit
 * refusal is not), so the estimate can be zero while the attempts are still
 * worth a look: they are latency, and a retry storm in waiting.
 */
export function detectRetries(rows: RetryGroupRow[], windowDays: number): WasteFinding[] {
	const t = DETECTOR_THRESHOLDS;
	const factor = monthlyFactor(windowDays);
	return rows.flatMap((row) => {
		const monthly = row.failedCost * factor;
		if (monthly < t.minMonthlyUsd && row.failed < t.retries.minFailedWithoutCost) return [];
		return [
			finding("retries", row, {
				windowWaste: row.failedCost,
				low: row.failedCost,
				high: row.failedCost,
				factor,
				confidence: "high",
				priceBasis: "recorded",
				metrics: { groups: row.groups, attempts: row.attempts, failed: row.failed, maxAttempts: row.maxAttempts },
				examples: row.examples,
			}),
		];
	});
}

// ---------------------------------------------------------- redundant calls

/**
 * Redundant calls: the same prompt to the same model more than once in one
 * request. When prompt content is kept the match is on content and the
 * waste is near certain; otherwise it is on prompt size, and the low end
 * takes half.
 */
export function detectRedundant(rows: RedundantGroupRow[], windowDays: number): WasteFinding[] {
	const t = DETECTOR_THRESHOLDS;
	const factor = monthlyFactor(windowDays);
	return rows.flatMap((row) => {
		if (row.extraCalls < t.redundant.minExtraCalls) return [];
		if (row.wastedCost * factor < t.minMonthlyUsd) return [];
		const contentMatched = row.groups > 0 && row.contentMatchedGroups / row.groups >= 0.5;
		return [
			finding("redundant_calls", row, {
				windowWaste: row.wastedCost,
				low: row.wastedCost * (contentMatched ? 0.9 : 0.5),
				high: row.wastedCost,
				factor,
				confidence: contentMatched ? "high" : "medium",
				priceBasis: "recorded",
				metrics: { groups: row.groups, calls: row.calls, extraCalls: row.extraCalls, contentMatched: contentMatched ? 1 : 0 },
				examples: row.examples,
			}),
		];
	});
}

// --------------------------------------------------------- no prompt cache

/**
 * Prompt caching not used. Every call on the path carries at least
 * `inputP05` tokens: that floor is the system prompt, tools and fixed
 * context the code sends every time, and it is large enough to cache. If
 * almost no call read from cache, the floor was paid at full price each
 * time. The low end assumes half the floor is a stable prefix; the high end
 * all of it.
 */
export function detectNoPromptCache(paths: CodePath[], prices: ModelPrice[], windowDays: number): WasteFinding[] {
	const t = DETECTOR_THRESHOLDS;
	const factor = monthlyFactor(windowDays);
	return paths.flatMap((path) => {
		const provider = normalizeProviderHint(path.provider);
		if (!CACHE_PROVIDERS.has(provider)) return [];
		if (path.calls < t.cache.minCalls || path.inputP05 < t.cache.minPrefixTokens) return [];
		const cachedShare = path.calls ? path.cachedCalls / path.calls : 0;
		if (cachedShare > t.cache.maxCachedShare) return [];
		const price = pricePerToken(path, prices);
		if (!price) return [];
		const ratio = price.cacheRead !== null ? Math.min(1, price.cacheRead / price.input) : DEFAULT_CACHE_RATIO[provider] ?? FALLBACK_CACHE_RATIO;
		const uncachedCalls = path.calls - path.cachedCalls;
		const full = uncachedCalls * path.inputP05 * price.input * (1 - ratio);
		if (full * factor < t.minMonthlyUsd) return [];
		return [
			finding("no_prompt_cache", path, {
				windowWaste: full,
				low: full * 0.5,
				high: full,
				factor,
				confidence: "medium",
				priceBasis: price.basis,
				metrics: { calls: path.calls, prefixTokens: Math.round(path.inputP05), cachedShare: round(cachedShare), cacheRatio: round(ratio), automatic: provider === "openai" || provider === "azure" ? 1 : 0 },
				examples: exampleOf(path),
			}),
		];
	});
}

// ------------------------------------------------------------ prompt bloat

/**
 * Prompt bloat: the average prompt on a path grew by a quarter or more
 * between the two halves of the window while the answers did not. Growing
 * history, retrieved context nobody trims, or a template that keeps
 * accreting instructions. The saving is the growth, priced as input, over
 * the calls that paid it.
 */
export function detectPromptBloat(paths: CodePath[], prices: ModelPrice[], windowDays: number): WasteFinding[] {
	const t = DETECTOR_THRESHOLDS;
	// The second half is half the window: its calls are scaled from that.
	const factor = monthlyFactor(windowDays / 2);
	return paths.flatMap((path) => {
		if (path.callsFirst < t.bloat.minCallsPerHalf || path.callsSecond < t.bloat.minCallsPerHalf) return [];
		if (path.inputAvgFirst <= 0) return [];
		const growth = path.inputAvgSecond / path.inputAvgFirst - 1;
		if (growth < t.bloat.minGrowth) return [];
		const outputGrowth = path.outputAvgFirst > 0 ? path.outputAvgSecond / path.outputAvgFirst - 1 : 0;
		if (outputGrowth > growth * t.bloat.maxOutputGrowthShare) return [];
		const price = pricePerToken(path, prices);
		if (!price) return [];
		const extraTokens = path.inputAvgSecond - path.inputAvgFirst;
		const waste = extraTokens * path.callsSecond * price.input;
		if (waste * factor < t.minMonthlyUsd) return [];
		return [
			finding("prompt_bloat", path, {
				windowWaste: waste,
				low: waste * 0.5,
				high: waste,
				factor,
				confidence: growth >= 0.5 ? "medium" : "low",
				priceBasis: price.basis,
				metrics: {
					before: Math.round(path.inputAvgFirst),
					after: Math.round(path.inputAvgSecond),
					growth: round(growth),
					outputGrowth: round(outputGrowth),
					calls: path.callsSecond,
				},
				examples: exampleOf(path),
			}),
		];
	});
}

// ---------------------------------------------------------- oversized model

/**
 * The strongest small model from the same provider that is at least
 * `minPriceRatio` times cheaper on input: the one most likely to do the same
 * short task well.
 */
export function cheaperSibling(premium: ModelPrice, prices: ModelPrice[], minPriceRatio: number = DETECTOR_THRESHOLDS.oversized.minPriceRatio): ModelPrice | null {
	const provider = normalizeProviderHint(premium.provider);
	let best: ModelPrice | null = null;
	for (const candidate of prices) {
		if (normalizeProviderHint(candidate.provider) !== provider) continue;
		const id = normalizeModelId(candidate.modelId);
		if (!SMALL_MODEL.test(id) || NOT_A_CHAT_MODEL.test(id)) continue;
		if (candidate.input <= 0 || candidate.output <= 0) continue;
		if (premium.input / candidate.input < minPriceRatio) continue;
		if (!best || candidate.input > best.input || (candidate.input === best.input && (candidate.updatedAt || "") > (best.updatedAt || ""))) best = candidate;
	}
	return best;
}

/**
 * A premium model on short answers: the path asks the most expensive model
 * for replies of a few dozen tokens to modest prompts — classification,
 * extraction, routing, yes/no. A small model from the same provider usually
 * does those as well. The saving is the path's cost at the small model's
 * price; the low end takes half, because some calls may need the large one.
 */
export function detectOversizedModel(paths: CodePath[], prices: ModelPrice[], windowDays: number): WasteFinding[] {
	const t = DETECTOR_THRESHOLDS;
	const factor = monthlyFactor(windowDays);
	if (!prices.length) return [];
	return paths.flatMap((path) => {
		if (path.calls < t.oversized.minCalls) return [];
		if (path.outputP90 <= 0 || path.outputP90 > t.oversized.maxOutputP90 || path.inputP50 > t.oversized.maxInputP50) return [];
		if (path.calls && path.toolCalls / path.calls > t.oversized.maxToolCallShare) return [];
		if (SMALL_MODEL.test(normalizeModelId(path.model))) return [];
		const match = matchModelPrice(path.model, prices, normalizeProviderHint(path.provider));
		const premium = match.price;
		if (!premium || premium.input < t.oversized.minPremiumInputPerM) return [];
		const cheaper = cheaperSibling(premium, prices);
		if (!cheaper) return [];
		const current = path.cost > 0 ? path.cost : (path.inputTokens * premium.input + path.outputTokens * premium.output) / 1e6;
		const projected = (path.inputTokens * cheaper.input + path.outputTokens * cheaper.output) / 1e6;
		const saving = current - projected;
		if (saving * factor < t.minMonthlyUsd) return [];
		return [
			finding("oversized_model", path, {
				windowWaste: saving,
				low: saving * 0.5,
				high: saving,
				factor,
				confidence: "medium",
				priceBasis: match.basis === "exact" ? "exact" : "family",
				metrics: {
					calls: path.calls,
					outputP90: Math.round(path.outputP90),
					inputP50: Math.round(path.inputP50),
					alternative: cheaper.modelId,
					priceRatio: round(premium.input / cheaper.input),
				},
				examples: exampleOf(path),
			}),
		];
	});
}

/**
 * The detectors that read code paths work per (service, operation, model):
 * the entry point splits a path's calls further than a fix does (one prompt
 * template serves many routes). Rows are merged to that grain first, keeping
 * the costliest entry point for the label.
 */
export function mergeByOperation(paths: CodePath[]): CodePath[] {
	const merged = new Map<string, CodePath & { _entryCost: number }>();
	for (const path of paths) {
		const key = `${path.service}|${path.operation}|${path.model}`;
		const prev = merged.get(key);
		if (!prev) {
			merged.set(key, { ...path, _entryCost: path.cost });
			continue;
		}
		const calls = prev.calls + path.calls;
		const weighted = (a: number, wa: number, b: number, wb: number) => (wa + wb > 0 ? (a * wa + b * wb) / (wa + wb) : 0);
		const next = {
			...prev,
			calls,
			traces: prev.traces + path.traces,
			errors: prev.errors + path.errors,
			toolCalls: prev.toolCalls + path.toolCalls,
			cost: prev.cost + path.cost,
			inputTokens: prev.inputTokens + path.inputTokens,
			outputTokens: prev.outputTokens + path.outputTokens,
			cacheReadTokens: prev.cacheReadTokens + path.cacheReadTokens,
			cachedCalls: prev.cachedCalls + path.cachedCalls,
			// Percentiles do not add; the smallest floor and the largest p90 are the safe sides.
			inputP05: Math.min(prev.inputP05, path.inputP05),
			inputP50: weighted(prev.inputP50, prev.calls, path.inputP50, path.calls),
			outputP90: Math.max(prev.outputP90, path.outputP90),
			callsFirst: prev.callsFirst + path.callsFirst,
			callsSecond: prev.callsSecond + path.callsSecond,
			inputAvgFirst: weighted(prev.inputAvgFirst, prev.callsFirst, path.inputAvgFirst, path.callsFirst),
			inputAvgSecond: weighted(prev.inputAvgSecond, prev.callsSecond, path.inputAvgSecond, path.callsSecond),
			outputAvgFirst: weighted(prev.outputAvgFirst, prev.callsFirst, path.outputAvgFirst, path.callsFirst),
			outputAvgSecond: weighted(prev.outputAvgSecond, prev.callsSecond, path.outputAvgSecond, path.callsSecond),
			costWithVersion: prev.costWithVersion + path.costWithVersion,
			versions: Math.max(prev.versions, path.versions),
			_entryCost: Math.max(prev._entryCost, path.cost),
		};
		if (path.cost > prev._entryCost) {
			next.entry = path.entry;
			next.entryKind = path.entryKind;
			next.example = path.example ?? prev.example;
		}
		merged.set(key, next);
	}
	return Array.from(merged.values()).map(({ _entryCost: _ignored, ...path }) => path);
}

/** Every detector over one window, costliest first. */
export function detectWaste(input: {
	paths: CodePath[];
	retries: RetryGroupRow[];
	redundant: RedundantGroupRow[];
	prices: ModelPrice[];
	windowDays: number;
}): WasteFinding[] {
	const byOperation = mergeByOperation(input.paths);
	return [
		...detectRetries(input.retries, input.windowDays),
		...detectRedundant(input.redundant, input.windowDays),
		...detectNoPromptCache(byOperation, input.prices, input.windowDays),
		...detectPromptBloat(byOperation, input.prices, input.windowDays),
		...detectOversizedModel(byOperation, input.prices, input.windowDays),
	].sort((a, b) => b.monthlyHigh - a.monthlyHigh || b.monthlyLow - a.monthlyLow || a.id.localeCompare(b.id));
}

/**
 * Savings across findings, without counting a path's money twice: several
 * detectors can fire on one path (a bloated prompt that is also uncached),
 * and their savings overlap. Per path the largest finding counts in full and
 * the rest not at all, which understates rather than overstates.
 */
export function totalSavings(findings: WasteFinding[]): { monthlyLow: number; monthlyHigh: number } {
	const perPath = new Map<string, { low: number; high: number }>();
	for (const f of findings) {
		const key = `${f.service}|${f.operation}|${f.model}`;
		const prev = perPath.get(key);
		if (!prev || f.monthlyHigh > prev.high) perPath.set(key, { low: Math.max(prev?.low ?? 0, f.monthlyLow), high: f.monthlyHigh });
		else perPath.set(key, { low: Math.max(prev.low, f.monthlyLow), high: prev.high });
	}
	let low = 0;
	let high = 0;
	perPath.forEach((v) => {
		low += v.low;
		high += v.high;
	});
	return { monthlyLow: round(low), monthlyHigh: round(high) };
}
