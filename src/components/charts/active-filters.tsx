"use client";

/**
 * SHIELD: investigation charts — the filters a chart selection set, shown as
 * chips one row above what they narrow, each with its own clear and a Clear
 * all. Nothing renders when no filter is set.
 */

import { X } from "lucide-react";
import getMessage from "@/constants/messages";

export type ActiveFilter = { id: string; label: string; onClear: () => void };

export default function ActiveFilters({ filters, onClearAll }: { filters: ActiveFilter[]; onClearAll?: () => void }) {
	const m = getMessage();
	if (!filters.length) return null;
	return (
		<div role="group" aria-label={m.CHART_FILTERS_LABEL} className="flex flex-wrap items-center gap-1.5">
			{filters.map((f) => (
				<span
					key={f.id}
					data-testid="chart-filter-chip"
					className="inline-flex items-center gap-1 rounded-full border border-sky-200 bg-sky-50 py-0.5 pl-2 pr-1 text-xs font-medium text-sky-800 dark:border-sky-900 dark:bg-sky-950/50 dark:text-sky-200"
				>
					{f.label}
					<button
						type="button"
						onClick={f.onClear}
						aria-label={m.CHART_FILTER_CLEAR(f.label)}
						className="rounded-full p-0.5 hover:bg-sky-100 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-sky-600 dark:hover:bg-sky-900"
					>
						<X className="h-3 w-3" aria-hidden />
					</button>
				</span>
			))}
			{onClearAll && filters.length > 1 ? (
				<button type="button" onClick={onClearAll} className="text-xs font-medium text-sky-700 hover:underline dark:text-sky-400">
					{m.CHART_FILTERS_CLEAR_ALL}
				</button>
			) : null}
		</div>
	);
}
