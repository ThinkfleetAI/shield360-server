import { normalizeVendor, vendorForApp, vendorForService, vendorForTool } from "@/lib/platform/collector/ai-catalog";
import {
	loadSubscriptions,
	priceGroup,
	reportsSubscription,
	subscriptionFor,
	type Coverage,
	type TenantSubscription,
	type UsageRow,
} from "@/lib/platform/collector/cost";
import { loadModelPrices, matchModelPrice, providerForTool, type ModelPrice } from "@/lib/platform/collector/pricing";
import { getChatModelCostPerM, promptTokensIncludeCache } from "@/lib/platform/pricing/chat-cost";
import { activityDays, siteTimeByDay, aiAppTimeByDay, usageSplit, type ActivityDays, type DailyTime, type UsageSplit } from "./data";
import { windowFor, type CheckContext, type CheckWindow } from "./types";

// Usage priced the way the Costs page prices it — the same price table, the
// same coverage rules (cost.ts) — so a check's dollars agree with the page's.

export type Tokens = { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number };

export type PricedUsage = UsageSplit & {
	vendor: string;
	coverage: Coverage;
	/** All of the row's tokens at list API rates. */
	cost: number;
	priceBasis: "exact" | "family" | "unpriced";
	/** The price used, when one was found. */
	price: ModelPrice | null;
	/** The subscription that pays for it, when covered. */
	subscriptionId: string | null;
};

const toUsageRow = (row: Pick<UsageSplit, "tool" | "model" | "userName" | "authType" | "plan" | "overageEnabled"> & Tokens & { responses?: number }): UsageRow => ({
	tool: row.tool,
	model: row.model,
	user_name: row.userName,
	auth_type: row.authType,
	plan: row.plan,
	overage_enabled: row.overageEnabled ? 1 : 0,
	responses: row.responses ?? 0,
	input_tokens: row.inputTokens,
	output_tokens: row.outputTokens,
	cache_read_tokens: row.cacheReadTokens,
	cache_write_tokens: row.cacheWriteTokens,
});

export function coverageOf(row: Pick<UsageSplit, "tool" | "model" | "userName" | "authType" | "plan" | "overageEnabled">, subscriptions: TenantSubscription[]): { coverage: Coverage; subscriptionId: string | null } {
	if (!reportsSubscription(row.authType)) return { coverage: "metered", subscriptionId: null };
	const sub = subscriptionFor(toUsageRow({ ...row, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }), subscriptions);
	return sub ? { coverage: "subscription", subscriptionId: sub.id } : { coverage: "untracked", subscriptionId: null };
}

/** What these tokens cost at this price, with the provider's own rule for whether input includes cached tokens. */
export function costAt(price: ModelPrice, tool: string, tokens: Tokens): number {
	return getChatModelCostPerM(
		{
			inputPricePerMToken: price.input,
			outputPricePerMToken: price.output,
			cacheReadPricePerMToken: price.cacheRead,
			cacheCreationPricePerMToken: price.cacheWrite,
		},
		{
			promptTokens: tokens.inputTokens,
			completionTokens: tokens.outputTokens,
			cacheReadTokens: tokens.cacheReadTokens,
			cacheCreationTokens: tokens.cacheWriteTokens,
		},
		{ promptTokensIncludeCache: promptTokensIncludeCache(providerForTool(tool), tokens.inputTokens, tokens.cacheReadTokens, tokens.cacheWriteTokens) }
	);
}

/** Prices each row as the Costs page would: its coverage, its cost at list rates, and the price used. */
export function priceUsage(rows: UsageSplit[], prices: ModelPrice[], subscriptions: TenantSubscription[]): PricedUsage[] {
	return rows.map((row) => {
		const { coverage, subscriptionId } = coverageOf(row, subscriptions);
		const priced = priceGroup(toUsageRow(row), prices);
		const match = matchModelPrice(row.model, prices, providerForTool(row.tool));
		return {
			...row,
			vendor: vendorForTool(row.tool),
			coverage,
			subscriptionId,
			cost: priced.apiEquivalentCost,
			priceBasis: priced.priceBasis,
			price: match.price,
		};
	});
}

/** Cost of a set of tokens on a row's model, at the row's price; zero when unpriced. */
export function costOfTokens(row: Pick<UsageSplit, "tool" | "model" | "userName" | "authType" | "plan" | "overageEnabled">, tokens: Tokens, prices: ModelPrice[]): number {
	return priceGroup(toUsageRow({ ...row, ...tokens }), prices).apiEquivalentCost;
}

/** Tokens in total. */
export const tokenTotal = (t: Tokens) => t.inputTokens + t.outputTokens + t.cacheReadTokens + t.cacheWriteTokens;

// ------------------------------------------------------------ scan memos

export const USAGE_WINDOW_DAYS = 30;

export const memoPrices = (ctx: CheckContext) => ctx.memo("prices", () => loadModelPrices(ctx.databaseConfigId));
export const memoSubscriptions = (ctx: CheckContext) => ctx.memo("subscriptions", () => loadSubscriptions(ctx.databaseConfigId));

const usageWindow = (ctx: CheckContext): CheckWindow => windowFor({ windowDays: USAGE_WINDOW_DAYS }, ctx.now);

/** The last thirty days of usage, priced. */
export const memoPricedUsage = (ctx: CheckContext) =>
	ctx.memo("priced-usage", async () => {
		const [rows, prices, subscriptions] = await Promise.all([usageSplit(ctx.databaseConfigId, usageWindow(ctx)), memoPrices(ctx), memoSubscriptions(ctx)]);
		return priceUsage(rows, prices, subscriptions);
	});

export const memoSiteTime = (ctx: CheckContext, window: CheckWindow, days: number): Promise<DailyTime[]> =>
	ctx.memo(`site:${days}`, () => siteTimeByDay(ctx.databaseConfigId, window));

export const memoAiAppTime = (ctx: CheckContext, window: CheckWindow, days: number): Promise<DailyTime[]> =>
	ctx.memo(`apps:${days}`, () => aiAppTimeByDay(ctx.databaseConfigId, window));

export const memoActivityDays = (ctx: CheckContext): Promise<ActivityDays[]> => ctx.memo("activity-days", () => activityDays(ctx.databaseConfigId, usageWindow(ctx)));

/** The vendor a usage row, website or app belongs to. */
export function vendorOfActivity(source: ActivityDays["source"] | "site" | "app" | "usage", name: string): string {
	if (source === "usage") return vendorForTool(name);
	if (source === "site") return vendorForService(name);
	return vendorForApp(name);
}

export { normalizeVendor };
