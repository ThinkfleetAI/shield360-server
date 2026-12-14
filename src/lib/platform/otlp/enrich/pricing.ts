import {
	loadModelPrices,
	matchModelPrice,
	type ModelPrice,
} from "@/lib/platform/collector/pricing";
import {
	getChatModelCostPerM,
	promptTokensIncludeCache,
} from "@/lib/platform/pricing/chat-cost";

// Putting a cost on a span at ingest.
//
// The collector's shield360enrich processor does this for the bundled
// database from assets/pricing.json. Here it is done for every other tenant,
// from the tenant's own Manage Models prices, with the same rules: only when
// the span names a model and token counts, never over a cost the SDK set
// unless asked to, and with the basis of the match written beside the cost so
// a reader can tell a list price from a same-family approximation.

export const ATTR = {
	requestModel: "gen_ai.request.model",
	responseModel: "gen_ai.response.model",
	provider: "gen_ai.provider.name",
	system: "gen_ai.system",
	operation: "gen_ai.operation.name",
	inputTokens: "gen_ai.usage.input_tokens",
	outputTokens: "gen_ai.usage.output_tokens",
	cacheRead: "gen_ai.usage.cache_read.input_tokens",
	cacheCreation: "gen_ai.usage.cache_creation.input_tokens",
	/** The part of cacheCreation written to a one-hour cache. */
	cacheCreation1h: "gen_ai.usage.cache_creation_1h.input_tokens",
	cost: "gen_ai.usage.cost",
	pricingBasis: "shield360.pricing.basis",
	pricingModel: "shield360.pricing.model",
	pricingSource: "shield360.pricing.source",
	// Shield360's coding-agent hooks. Their input count already includes
	// cache reads and writes, whatever the provider, and a session's
	// end-of-session summary repeats the whole session's tokens.
	codingAgentSession: "coding_agent.session.id",
	sessionOutcome: "coding_agent.session.outcome",
} as const;

export const PRICING_SOURCE = "ingest";

const EMBEDDING_OPERATIONS = new Set(["embeddings", "embedding", "embed"]);
const UNPRICED_OPERATIONS = new Set([
	"execute_tool",
	"tool",
	"create_agent",
	"invoke_agent",
	"agent",
	"workflow",
	"task",
	"retrieve",
	"framework",
]);

function numberOf(value: string | undefined): number {
	if (value === undefined || value === null || value === "") return 0;
	const n = Number(value);
	return Number.isFinite(n) ? n : 0;
}

/**
 * The rates for a request whose prompt is `promptTokens` long: the
 * long-context rates above the row's threshold, else the row's own. As the
 * collector's forPrompt: a long-context rate left at 0 keeps the normal one,
 * and there is no published long-context one-hour write rate, so one-hour
 * writes there are priced at the write rate.
 */
export function ratesForPrompt(price: ModelPrice, promptTokens: number) {
	const base = {
		input: price.input,
		output: price.output,
		cacheRead: price.cacheRead,
		cacheWrite: price.cacheWrite,
		cacheWrite1h: price.cacheWrite1h || 0,
	};
	const long = price.longContext;
	if (!long || long.threshold <= 0 || promptTokens <= long.threshold || long.input <= 0) return base;
	return {
		input: long.input,
		output: long.output || base.output,
		cacheRead: long.cacheRead || base.cacheRead,
		cacheWrite: long.cacheWrite || base.cacheWrite,
		cacheWrite1h: 0,
	};
}

function tokensOf(value: string | undefined): number {
	const n = numberOf(value);
	return n > 0 ? Math.trunc(n) : 0;
}

/**
 * Writes gen_ai.usage.cost on a span's attributes when it can. Returns
 * whether it did.
 */
export function priceSpanAttributes(
	attrs: Record<string, string>,
	prices: ModelPrice[],
	options: { overwrite?: boolean } = {}
): boolean {
	if (!prices.length) return false;
	if (!options.overwrite && numberOf(attrs[ATTR.cost]) > 0) return false;

	const model = attrs[ATTR.requestModel] || attrs[ATTR.responseModel] || "";
	if (!model) return false;
	const operation = (attrs[ATTR.operation] || "").toLowerCase();
	if (UNPRICED_OPERATIONS.has(operation)) return false;
	// A session summary carries the session's token totals with no cache
	// split. Pricing it would count the session's turns a second time.
	if (attrs[ATTR.sessionOutcome] !== undefined) return false;

	const input = tokensOf(attrs[ATTR.inputTokens]);
	const output = tokensOf(attrs[ATTR.outputTokens]);
	const cacheRead = tokensOf(attrs[ATTR.cacheRead]);
	const cacheCreation = tokensOf(attrs[ATTR.cacheCreation]);
	const cacheCreation1h = tokensOf(attrs[ATTR.cacheCreation1h]);
	if (!input && !output && !cacheRead && !cacheCreation) return false;

	const provider = attrs[ATTR.provider] || attrs[ATTR.system] || "";
	const match = matchModelPrice(model, prices, provider);
	if (!match.price) return false;

	let cost: number;
	if (EMBEDDING_OPERATIONS.has(operation)) {
		cost = (input / 1_000_000) * match.price.input;
	} else {
		const inclusive =
			attrs[ATTR.codingAgentSession] !== undefined ||
			promptTokensIncludeCache(provider, input, cacheRead, cacheCreation);
		const rates = ratesForPrompt(match.price, inclusive ? input : input + cacheRead + cacheCreation);
		cost = getChatModelCostPerM(
			{
				inputPricePerMToken: rates.input,
				outputPricePerMToken: rates.output,
				cacheReadPricePerMToken: rates.cacheRead,
				cacheCreationPricePerMToken: rates.cacheWrite,
				cacheCreation1hPricePerMToken: rates.cacheWrite1h,
			},
			{
				promptTokens: input,
				completionTokens: output,
				cacheReadTokens: cacheRead,
				cacheCreationTokens: cacheCreation,
				cacheCreation1hTokens: cacheCreation1h,
			},
			{ promptTokensIncludeCache: inclusive }
		);
	}

	attrs[ATTR.cost] = String(cost);
	attrs[ATTR.pricingBasis] = match.basis;
	attrs[ATTR.pricingSource] = PRICING_SOURCE;
	if (match.basis === "family" && match.matchedModel) {
		attrs[ATTR.pricingModel] = match.matchedModel;
	}
	return true;
}

/** How long a tenant's price table is reused on the ingest path. */
export const PRICE_TABLE_TTL_MS = 5 * 60 * 1000;

const tables = new Map<string, { at: number; prices: ModelPrice[] }>();

/** A tenant's prices, reused for a few minutes: ingest is hot and prices are not. */
export async function priceTableFor(tenantId: string, now: number = Date.now()): Promise<ModelPrice[]> {
	const cached = tables.get(tenantId);
	if (cached && now - cached.at < PRICE_TABLE_TTL_MS) return cached.prices;
	const prices = await loadModelPrices(tenantId);
	tables.set(tenantId, { at: now, prices });
	return prices;
}

/** For tests. */
export function resetPriceTables(): void {
	tables.clear();
}
