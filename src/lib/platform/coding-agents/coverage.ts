import {
	loadSubscriptions,
	priceGroup,
	reportsSubscription,
	subscriptionFor,
	type TenantSubscription,
} from "@/lib/platform/collector/cost";
import { loadModelPrices, type ModelPrice } from "@/lib/platform/collector/pricing";
import type { CodingSessionDigest } from "@/lib/platform/coding-agents/queries";

// What a coding session's cost figure means, and who paid it.
//
// The session page showed one number, "Cost", stamped by the CLI at list API
// prices. On a subscription seat that number was never charged to anyone; on
// an API key it was. The Costs page has told those apart for a while — it
// prices usage through one price book and classifies every group as metered,
// covered by a seat, or untracked — but the session page could not, because
// the spans did not say how the tool was paid for. They do now: the hook
// stamps the tool's own billing facts on the session, and this turns them
// into the same answer the Costs page would give for the same usage.

export type SessionCoverage = {
	/** What the tokens would have cost at list API rates. */
	apiEquivalentUsd: number;
	/** Where that figure came from. */
	priceBasis: "vendor" | "exact" | "family" | "unpriced";
	pricedAs?: string;
	/** Who paid: a seat, the meter, a plan with no seat on file, or nobody said. */
	coverage: "subscription" | "metered" | "untracked" | "unknown";
	/** What was actually charged for this session; null when nobody can say. */
	chargedUsd: number | null;
	subscription?: { id: string; name: string; plan: string; seatUser: string };
	billingMode: string;
	billingPlan: string;
	overageEnabled: boolean;
	/** The identity a seat is matched on: the machine's OS user, as seats are kept. */
	seatUser: string;
};

export type CoverageInputs = Pick<
	CodingSessionDigest,
	| "tool"
	| "model"
	| "cost_usd"
	| "input_tokens"
	| "output_tokens"
	| "cache_read_tokens"
	| "cache_write_tokens"
	| "os_user"
	| "billing_mode"
	| "billing_plan"
	| "billing_overage"
>;

/**
 * The seat is held by a person as the collector names them — the OS user —
 * so that is what a session is matched on. A session that only carries an
 * email (older CLI) falls back to its local part, which is what the OS user
 * usually is.
 */
export function seatUserFor(digest: Pick<CodingSessionDigest, "os_user"> & { user?: string }): string {
	const os = String(digest.os_user ?? "").trim().toLowerCase();
	if (os) return os;
	const user = String(digest.user ?? "").trim().toLowerCase();
	if (!user || user === "unknown") return "";
	return user.includes("@") ? user.split("@")[0] : user;
}

/** Pure: the coverage answer given the digest and what the tenant has on file. */
export function coverageFor(
	digest: CoverageInputs & { user?: string },
	subscriptions: TenantSubscription[],
	prices: ModelPrice[]
): SessionCoverage {
	const tool = String(digest.tool ?? "");
	const seatUser = seatUserFor(digest);

	// The vendor's own figure is authoritative when it stamped one; the price
	// book fills in when it did not (Cursor never sends USD), so the two pages
	// price the same tokens the same way.
	let apiEquivalentUsd = Number(digest.cost_usd ?? 0);
	let priceBasis: SessionCoverage["priceBasis"] = "vendor";
	let pricedAs: string | undefined;
	if (!(apiEquivalentUsd > 0)) {
		const priced = priceGroup(
			{
				tool,
				model: digest.model,
				input_tokens: digest.input_tokens,
				output_tokens: digest.output_tokens,
				cache_read_tokens: digest.cache_read_tokens,
				cache_write_tokens: digest.cache_write_tokens,
			},
			prices
		);
		apiEquivalentUsd = priced.apiEquivalentCost;
		priceBasis = priced.priceBasis;
		pricedAs = priced.pricedAs;
	}

	const billingMode = String(digest.billing_mode ?? "");
	const billingPlan = String(digest.billing_plan ?? "");
	const overageEnabled = Boolean(digest.billing_overage);

	let coverage: SessionCoverage["coverage"] = "unknown";
	let chargedUsd: number | null = null;
	let subscription: SessionCoverage["subscription"];

	if (reportsSubscription(billingMode)) {
		const match = subscriptionFor({ tool, plan: billingPlan, user_name: seatUser }, subscriptions);
		if (match) {
			coverage = "subscription";
			// A seat pays whether or not anyone types; the tokens themselves
			// cost nothing more. With overage on, usage past the plan can
			// reach a bill, which is flagged rather than priced.
			chargedUsd = 0;
			subscription = { id: match.id, name: match.name, plan: match.plan, seatUser };
		} else {
			coverage = "untracked";
		}
	} else if (billingMode) {
		coverage = "metered";
		chargedUsd = apiEquivalentUsd;
	}

	return {
		apiEquivalentUsd,
		priceBasis,
		pricedAs,
		coverage,
		chargedUsd,
		subscription,
		billingMode,
		billingPlan,
		overageEnabled,
		seatUser,
	};
}

/** Coverage for one session, against what the tenant has on file. */
export async function sessionCoverage(
	tenantId: string,
	digest: CoverageInputs & { user?: string }
): Promise<SessionCoverage> {
	const [subscriptions, prices] = await Promise.all([loadSubscriptions(tenantId), loadModelPrices(tenantId)]);
	return coverageFor(digest, subscriptions, prices);
}
