"use client";

/**
 * SHIELD: Command center — what the window's security events add up to, by
 * OWASP category (lib/command/view.ts THREAT_CATEGORIES). Each cell opens
 * the page where those events are worked. A category whose part the caller
 * cannot see shows no number.
 */

import Link from "next/link";
import getMessage from "@/constants/messages";
import type { CommandSecurity } from "@/lib/command/shared";
import { threatCounts } from "@/lib/command/view";
import { cn } from "@/lib/utils";

// Four steps of rose, by share of the busiest category; none is stone.
const heat = (events: number, max: number) => {
	if (!events) return "border-stone-200 bg-stone-50 text-stone-500 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-400";
	const share = events / Math.max(max, 1);
	if (share > 0.66) return "border-rose-300 bg-rose-200 text-rose-900 dark:border-rose-800 dark:bg-rose-900/70 dark:text-rose-100";
	if (share > 0.33) return "border-rose-200 bg-rose-100 text-rose-800 dark:border-rose-900 dark:bg-rose-950/80 dark:text-rose-200";
	return "border-rose-100 bg-rose-50 text-rose-700 dark:border-rose-950 dark:bg-rose-950/40 dark:text-rose-300";
};

export function ThreatMap({ security }: { security: CommandSecurity }) {
	const m = getMessage();
	const cells = threatCounts(security);
	const max = Math.max(0, ...cells.map((c) => c.events ?? 0));
	const families = ["llm", "web", "own"] as const;
	return (
		<div className="flex flex-col gap-3" data-testid="command-threat-map">
			<p className="text-xs text-stone-500 dark:text-stone-400">{m.COMMAND_VIEW_THREATS_NOTE}</p>
			{families.map((family) => (
				<div key={family} className="flex flex-col gap-1.5">
					<h3 className="text-xs font-medium text-stone-500 dark:text-stone-400">{m.COMMAND_VIEW_THREAT_FAMILIES[family]}</h3>
					<div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3 xl:grid-cols-6">
						{cells
							.filter((c) => c.category.family === family)
							.map(({ category, events }) => {
								const label = m.COMMAND_VIEW_THREAT_LABELS[category.id];
								const value = events === null ? "—" : events.toLocaleString();
								return (
									<Link
										key={category.id}
										href={category.link}
										aria-label={m.COMMAND_VIEW_THREAT_CELL(category.id === "CUSTOM" ? "" : category.id, label, value)}
										className={cn(
											"flex min-h-16 flex-col justify-between rounded-md border p-2 transition-shadow hover:shadow-xs focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-stone-950 dark:focus-visible:ring-stone-300",
											heat(events ?? 0, max),
										)}
									>
										<span className="text-[11px] font-medium leading-tight">
											{category.id === "CUSTOM" ? null : <span className="mr-1 font-mono opacity-70">{category.id}</span>}
											{label}
										</span>
										<span className="text-lg font-semibold tabular-nums">{value}</span>
									</Link>
								);
							})}
					</div>
				</div>
			))}
		</div>
	);
}
