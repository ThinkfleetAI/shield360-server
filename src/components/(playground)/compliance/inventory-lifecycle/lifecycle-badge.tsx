"use client";

/**
 * SHIELD: inventory lifecycle — an asset's lifecycle state as a badge, and the
 * review queues (pending review, changed, vanished, unknown) as filter chips
 * for the inventory list.
 */

import getMessage from "@/constants/messages";
import type { LifecycleCounts, LifecycleState } from "@/lib/platform/governance/inventory/lifecycle/model";

const TONES: Record<LifecycleState, string> = {
	new: "bg-sky-50 text-sky-700 dark:bg-sky-950/50 dark:text-sky-300",
	unchanged: "bg-stone-100 text-stone-700 dark:bg-stone-800 dark:text-stone-300",
	changed: "bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300",
	vanished: "bg-red-50 text-red-700 dark:bg-red-950/50 dark:text-red-300",
	unknown: "bg-violet-50 text-violet-700 dark:bg-violet-950/50 dark:text-violet-300",
	retired: "bg-stone-100 text-stone-500 dark:bg-stone-800 dark:text-stone-400",
};

export function LifecycleBadge({ state }: { state: LifecycleState | null | undefined }) {
	const m = getMessage();
	if (!state) return <span className="text-xs text-stone-400 dark:text-stone-500" title={m.INVENTORY_LIFECYCLE_NOT_CHECKED_HINT}>{m.INVENTORY_LIFECYCLE_NOT_CHECKED}</span>;
	return (
		<span className={`inline-flex w-fit whitespace-nowrap rounded-sm px-1.5 py-0.5 text-xs font-medium ${TONES[state]}`} title={m.INVENTORY_LIFECYCLE_STATE_HINTS[state]}>
			{m.INVENTORY_LIFECYCLE_STATE_LABELS[state]}
		</span>
	);
}

/** The states a reviewer works through, in the order the queues are shown. */
export const REVIEW_QUEUES: LifecycleState[] = ["new", "changed", "vanished", "unknown"];

export function LifecycleQueues({ counts, active, onSelect, unavailable }: { counts?: LifecycleCounts; active?: string; onSelect: (state: string) => void; unavailable?: boolean }) {
	const m = getMessage();
	if (unavailable) return <p className="text-xs text-amber-700 dark:text-amber-400">{m.INVENTORY_LIFECYCLE_UNAVAILABLE}</p>;
	if (!counts) return null;
	return (
		<div className="flex flex-wrap items-center gap-2" role="group" aria-label={m.INVENTORY_LIFECYCLE_QUEUES}>
			<span className="text-xs font-medium text-stone-500 dark:text-stone-400">{m.INVENTORY_LIFECYCLE_QUEUES}</span>
			{REVIEW_QUEUES.map((state) => {
				const selected = active === state;
				return (
					<button
						key={state}
						type="button"
						aria-pressed={selected}
						onClick={() => onSelect(selected ? "" : state)}
						className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs ${
							selected
								? "border-stone-900 bg-stone-900 text-white dark:border-stone-100 dark:bg-stone-100 dark:text-stone-900"
								: "border-stone-300 text-stone-700 hover:bg-stone-100 dark:border-stone-700 dark:text-stone-300 dark:hover:bg-stone-800"
						}`}
					>
						{m.INVENTORY_LIFECYCLE_QUEUE_LABELS[state]}
						<span className="tabular-nums">{(counts[state] || 0).toLocaleString()}</span>
					</button>
				);
			})}
		</div>
	);
}
