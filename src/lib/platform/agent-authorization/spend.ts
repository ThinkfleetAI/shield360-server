// SHIELD: agent authorization — the per-agent spend decision, in one place.
//
// The decision function (decide.ts) asks this, and only this, whether a call
// of an estimated cost fits an agent's limits. It is the seam a shared
// spend-decision function (budgets and chargeback enforcement for the proxy
// and hooks) replaces or wraps: keep the signature, change the body. Pure.

export type SpendLimits = { dailyUsd: number | null; monthlyUsd: number | null };
export type SpendSoFar = { todayUsd: number; monthUsd: number };
export type SpendVerdict = { allowed: true } | { allowed: false; reason: "no_spend_limit" | "daily_limit" | "monthly_limit" | "cost_unknown" };

/**
 * Whether `costUsd` more fits the limits. Default deny: an agent with no
 * limit at all may not spend, and a call whose cost is unknown (null, not a
 * number, or negative) is never counted as free — it is refused, because a
 * limit that can be dodged by not saying the cost is no limit.
 */
export function checkAgentSpend(limits: SpendLimits, spent: SpendSoFar, costUsd: number | null): SpendVerdict {
	if (limits.dailyUsd === null && limits.monthlyUsd === null) return { allowed: false, reason: "no_spend_limit" };
	if (costUsd === null || !Number.isFinite(costUsd) || costUsd < 0) return { allowed: false, reason: "cost_unknown" };
	const cost = costUsd;
	if (limits.dailyUsd !== null && spent.todayUsd + cost > limits.dailyUsd) return { allowed: false, reason: "daily_limit" };
	if (limits.monthlyUsd !== null && spent.monthUsd + cost > limits.monthlyUsd) return { allowed: false, reason: "monthly_limit" };
	return { allowed: true };
}

/**
 * What the call counts as: the higher of Shield360's price and the caller's
 * positive estimate; the estimate alone when Shield360 has no price; null
 * (unknown, refused under a limit) when there is neither.
 */
export function countedCost(serverPrice: number | null, estimate: number | null): number | null {
	const said = estimate !== null && Number.isFinite(estimate) && estimate > 0 ? estimate : null;
	if (serverPrice !== null) return Math.max(serverPrice, said ?? 0);
	return said;
}
