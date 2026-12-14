"use client";

// SHIELD: cost behind everything — a cost column's cell. The list renders
// first; its figures arrive from one read for the page (use-entity-costs.ts),
// and the cell says which of loading, hidden, failed, nothing priced or the
// figure it is.

import getMessage from "@/constants/messages";
import type { CostWindow, EntityCost } from "@/lib/platform/cost/entity-cost-shared";
import CostChip from "./cost-chip";
import type { EntityCostState } from "./use-entity-costs";

export default function CostCell({ state, cost, window, currency }: { state: EntityCostState; cost: EntityCost | null | undefined; window?: CostWindow | null; currency?: string }) {
	const m = getMessage();
	if (state === "idle" || state === "loading") {
		return <span role="status" aria-label={m.COST_LOADING} className="inline-block h-3 w-14 animate-pulse rounded-sm bg-bg-tertiary align-middle" />;
	}
	if (state === "ok" && cost) return <CostChip cost={cost} window={window} currency={currency} />;
	const title = state === "denied" ? m.COST_HIDDEN_TITLE : state === "error" ? m.COST_FAILED_TITLE : m.COST_NONE_TITLE;
	return (
		<span className="text-xs text-tertiary" title={title}>
			{m.COST_NONE}
		</span>
	);
}
