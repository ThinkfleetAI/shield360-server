// SHIELD: external APIs — how a cost reads on the page. Every figure carries
// its label (always "Estimated" here), what it was made from, and a title
// saying how. Safe in the browser.

import getMessage from "@/constants/messages";
import type { CostFigure, PriceUnit } from "./shared";

export function fmtUsd(amount: number): string {
	const abs = Math.abs(amount);
	const digits = abs > 0 && abs < 0.01 ? 4 : 2;
	return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: digits, maximumFractionDigits: digits }).format(amount);
}

export const unitLabel = (unit: PriceUnit): string => (unit === "1k" ? getMessage().EXTERNAL_API_UNIT_1K : getMessage().EXTERNAL_API_UNIT_CALL);

export type CostLabel = { amount: string; label: string; source: string; title: string };

/** A cost figure as the page shows it: the amount, its "Estimated" label, its source and how it was arrived at. */
export function costLabel(cost: CostFigure): CostLabel {
	const m = getMessage();
	if (cost.basis === "usage") {
		return { amount: fmtUsd(cost.amount), label: m.EXTERNAL_API_COST_ESTIMATED, source: m.EXTERNAL_API_COST_USAGE, title: m.EXTERNAL_API_COST_USAGE_TITLE(cost.vendor ?? "") };
	}
	return {
		amount: fmtUsd(cost.amount),
		label: m.EXTERNAL_API_COST_ESTIMATED,
		source: m.EXTERNAL_API_COST_RATE,
		title: m.EXTERNAL_API_COST_RATE_TITLE(fmtUsd(cost.price ?? 0), unitLabel(cost.unit ?? "call")),
	};
}
