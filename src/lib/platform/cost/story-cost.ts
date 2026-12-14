// SHIELD: cost behind everything — an attack story's cost as a labeled
// figure: the totals the story already priced (AI usage on the ledger, the
// apps' compute for the attacker's server time) over the story's window.
// Shared by the cases list and the story itself, so both show the same
// figure. Safe in the browser.

import type { AttackStory, StoryCost } from "@/lib/platform/analyst/case-investigation/attack-story/types";
import { costOf, type CostWindow, type EntityCost } from "./entity-cost-shared";

const finite = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/** One story cost (its totals or a step's) as a figure over `window`, or null when it priced nothing. */
export function storyCostOf(cost: Partial<StoryCost> | null | undefined, window?: CostWindow): EntityCost | null {
	if (!cost) return null;
	return costOf(
		[
			{ source: "ai_usage", amount: finite(cost.aiUsd) },
			{ source: "compute_share", amount: finite(cost.computeUsd) },
		],
		window ? { window } : {}
	);
}

/** A case's figure from its story's totals, or null when the story priced nothing. */
export function caseCostOf(story: unknown): EntityCost | null {
	if (!story || typeof story !== "object") return null;
	const s = story as Partial<AttackStory>;
	const window = s.window && typeof s.window.start === "string" && typeof s.window.end === "string" ? { start: s.window.start, end: s.window.end } : undefined;
	return storyCostOf(s.totals, window);
}
