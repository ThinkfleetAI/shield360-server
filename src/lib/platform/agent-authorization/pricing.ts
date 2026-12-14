import { matchModelPrice } from "@/lib/platform/collector/pricing";
import { getChatModelCostPerM, promptTokensIncludeCache } from "@/lib/platform/pricing/chat-cost";
import { priceTableFor } from "@/lib/platform/otlp/enrich/pricing";
import { consoleLog } from "@/utils/log";
import { providerOf } from "./decide";

export { countedCost } from "./spend";

// SHIELD: agent authorization — what a model call costs, priced by Shield360.
//
// The check API (/api/agent-authorization/check) counts a model call against
// the agent's spend limits. The agent's own estimate is only a floor: when
// the caller says how many tokens the call may use, the call is priced here
// from the environment's model prices (Manage Models, the same table ingest
// prices spans from), and the higher of the two counts. A call Shield360
// cannot price and that carries no positive estimate has an unknown cost,
// which the spend decision refuses (spend.ts) — it never counts as free.

export type ModelCallTokens = { input: number; output: number };

const MAX_TOKENS = 100_000_000;

/** Whole, non-negative token counts within reason, or null when none were said. */
export function readTokens(input: unknown, output: unknown): ModelCallTokens | null | "invalid" {
	if (input === undefined && output === undefined) return null;
	const read = (v: unknown) => (v === undefined ? 0 : Number(v));
	const i = read(input);
	const o = read(output);
	const ok = (n: number) => Number.isInteger(n) && n >= 0 && n <= MAX_TOKENS;
	if (!ok(i) || !ok(o)) return "invalid";
	return i || o ? { input: i, output: o } : null;
}

/** The call's price in USD from the environment's model prices, or null when the model is not priced. */
export async function priceModelCall(tenantId: string, model: string, provider: string | undefined, tokens: ModelCallTokens): Promise<number | null> {
	try {
		const prices = await priceTableFor(tenantId);
		const resolvedProvider = providerOf(model, provider) || "";
		const { price } = matchModelPrice(model, prices, resolvedProvider || undefined);
		if (!price) return null;
		const long = price.longContext && tokens.input > price.longContext.threshold ? price.longContext : null;
		const cost = getChatModelCostPerM(
			{
				inputPricePerMToken: long ? long.input : price.input,
				outputPricePerMToken: long ? long.output : price.output,
				cacheReadPricePerMToken: long ? long.cacheRead : price.cacheRead,
				cacheCreationPricePerMToken: long ? long.cacheWrite : price.cacheWrite,
			},
			{ promptTokens: tokens.input, completionTokens: tokens.output },
			{ promptTokensIncludeCache: promptTokensIncludeCache(resolvedProvider, tokens.input, 0, 0) }
		);
		return Number.isFinite(cost) && cost >= 0 ? cost : null;
	} catch (error) {
		consoleLog(`Agent authorization: a model call could not be priced: ${String(error instanceof Error ? error.message : error).slice(0, 200)}`);
		return null;
	}
}
