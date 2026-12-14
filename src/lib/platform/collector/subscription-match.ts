import { normalizeVendor, vendorForTool } from "@/lib/platform/collector/ai-catalog";
import { OTHER_VENDOR } from "@/lib/platform/collector/subscription-catalog";
import type { TenantSubscription, UsageRow } from "@/lib/platform/collector/cost";

// SHIELD: which subscription pays for usage — moved out of cost.ts unchanged,
// so readers that only match (lib/platform/ai-plan) do not load the pricing
// and ClickHouse modules cost.ts needs. cost.ts re-exports both.

/**
 * The subscription that pays for this usage, if any.
 *
 * A subscription matches on the tool and the plan the collector reported,
 * and then only if the person holds a seat. An empty tool list means every
 * tool the subscription's vendor sells — a ChatGPT seat covers Codex and the
 * ChatGPT app, and nothing of Anthropic's — and an empty plan list means any
 * plan those tools report. Usage by someone without a seat is deliberately
 * *not* matched: that is the finding, not a rounding error.
 */
export function subscriptionFor(row: UsageRow, subscriptions: TenantSubscription[]): TenantSubscription | null {
	const user = String(row.user_name ?? "").toLowerCase();
	return subscriptionsMatching(row, subscriptions).find((subscription) => subscription.seatUsers.has(user)) ?? null;
}

/**
 * SHIELD: the subscriptions that would pay for this usage's tool and plan,
 * whoever holds a seat. The same match as `subscriptionFor`, without the seat:
 * it tells "no such subscription on record" apart from "the subscription is on
 * record, but this person holds no seat on it" — two findings with different
 * fixes (buy or record the plan, or assign a seat).
 */
export function subscriptionsMatching(row: Pick<UsageRow, "tool" | "plan">, subscriptions: TenantSubscription[]): TenantSubscription[] {
	const tool = String(row.tool ?? "").toLowerCase();
	const plan = String(row.plan ?? "").toLowerCase();
	const toolVendor = vendorForTool(tool);

	return subscriptions.filter((subscription) => {
		const vendor = normalizeVendor(subscription.vendor);
		const toolOk = subscription.matchTools.length ? subscription.matchTools.includes(tool) : vendor === OTHER_VENDOR || vendor === toolVendor;
		const planOk = !subscription.matchPlans.length || subscription.matchPlans.includes(plan);
		return toolOk && planOk;
	});
}
