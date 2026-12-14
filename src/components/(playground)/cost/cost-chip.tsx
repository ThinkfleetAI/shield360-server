"use client";

// SHIELD: cost behind everything — the one way a cost figure shows on any
// entity in any workspace: the amount, a Billed or Estimated badge, and a
// tooltip saying what it is made of, the window it covers and whose data it
// is. Names no page: a figure explains itself where it stands.

import { Badge } from "@/components/base/badges/badges";
import { Tooltip, TooltipTrigger } from "@/components/base/tooltip/tooltip";
import getMessage from "@/constants/messages";
import { formatCost, type CostWindow, type EntityCost } from "@/lib/platform/cost/entity-cost-shared";
import { cx } from "@/utils/cx";

const WHEN: Intl.DateTimeFormatOptions = { dateStyle: "medium", timeStyle: "short" };

export const formatCostInstant = (iso: string): string => {
	const d = new Date(iso);
	return Number.isNaN(d.getTime()) ? iso : d.toLocaleString("en-US", WHEN);
};

/** The tooltip's lines for a figure: its parts, cost per 1,000, window, scope and what kind of figure it is. */
export function costExplanation(cost: EntityCost, window?: CostWindow | null, currency = "USD"): string[] {
	const m = getMessage();
	const lines = cost.parts.map((p) => m.COST_PART_LINE(m.COST_SOURCE[p.source], formatCost(p.amount, currency), p.basis && p.source !== "ai_usage" ? m.COST_COMPUTE_BASIS[p.basis] : null));
	if (typeof cost.perThousand === "number" && cost.perThousand > 0) lines.push(m.COST_PER_THOUSAND(formatCost(cost.perThousand, currency)));
	const w = cost.window ?? window;
	if (w) lines.push(m.COST_WINDOW_LINE(formatCostInstant(w.start), formatCostInstant(w.end)));
	lines.push(m.COST_SCOPE_PROJECT);
	lines.push(cost.label === "billed" ? m.COST_BILLED_NOTE : m.COST_ESTIMATE_NOTE);
	return lines;
}

export function CostBadge({ label }: { label: EntityCost["label"] }) {
	const m = getMessage();
	return (
		<Badge size="sm" type="pill-color" color={label === "billed" ? "success" : "warning"}>
			{m.COST_LABEL[label]}
		</Badge>
	);
}

export default function CostChip({
	cost,
	window,
	currency = "USD",
	size = "sm",
	className,
}: {
	cost: EntityCost;
	/** The window the figures of a list cover; a figure with its own window keeps it. */
	window?: CostWindow | null;
	currency?: string;
	size?: "sm" | "lg";
	className?: string;
}) {
	const m = getMessage();
	const lines = costExplanation(cost, window, currency);
	const amount = formatCost(cost.amount, currency);
	return (
		<Tooltip
			title={m.COST_TOOLTIP_TITLE(m.COST_LABEL[cost.label])}
			description={
				<span className="flex flex-col gap-0.5">
					{lines.map((line) => (
						<span key={line}>{line}</span>
					))}
				</span>
			}
		>
			<TooltipTrigger
				aria-label={`${m.COST_TOOLTIP_TITLE(m.COST_LABEL[cost.label])}: ${amount}`}
				className={cx("inline-flex cursor-help items-center gap-1.5 rounded-sm focus-visible:ring-2 focus-visible:ring-brand", className)}
			>
				<span className={cx("tabular-nums text-text-primary", size === "lg" ? "text-lg font-semibold" : "text-sm")}>{amount}</span>
				<CostBadge label={cost.label} />
			</TooltipTrigger>
		</Tooltip>
	);
}
