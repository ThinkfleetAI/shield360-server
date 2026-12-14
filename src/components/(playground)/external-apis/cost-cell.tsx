"use client";

// SHIELD: external APIs — one cost figure with its label. SHIELD: cost behind
// everything — shown with the shared cost chip (amount, Estimated, and what
// it is made of: model usage, or calls at the host's price). A host with no
// price says so.

import CostChip from "@/components/(playground)/cost/cost-chip";
import getMessage from "@/constants/messages";
import { costOf } from "@/lib/platform/cost/entity-cost-shared";
import { perCall, type CostFigure } from "@/lib/external-apis/shared";

/** A host's figure as an entity cost: model usage, or calls at the price set (with its price per 1,000 calls). */
export function hostEntityCost(cost: CostFigure) {
	if (cost.basis === "usage") return costOf([{ source: "ai_usage", amount: cost.amount }]);
	return costOf([{ source: "api_price", amount: cost.amount }], { perThousand: cost.price !== undefined ? perCall(cost.price, cost.unit ?? "call") * 1000 : null });
}

export default function CostCell({ cost }: { cost: CostFigure | null }) {
	const m = getMessage();
	const figure = cost ? hostEntityCost(cost) : null;
	if (!cost || !figure) return <span className="text-xs text-stone-400 dark:text-stone-500">{m.EXTERNAL_API_COST_NONE}</span>;
	return <CostChip cost={figure} />;
}
