"use client";

// SHIELD: shared filter bar — a column header's quick filter: the column's
// commonest values (counted when it opens), each with + and −.

import { useState } from "react";
import { ListFilter } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import getMessage from "@/constants/messages";
import type { FilterScope } from "@/lib/platform/filter-query/model";
import { useFilterBar } from "./filter-bar-context";
import { useFieldValues } from "./use-field-counts";
import FilterableValue from "./filterable-value";

export default function ColumnQuickFilter({ scope, fieldKey, column }: { scope: FilterScope; fieldKey: string; column: string }) {
	const m = getMessage();
	const bar = useFilterBar();
	const [open, setOpen] = useState(false);
	const values = useFieldValues(bar?.signal ?? "logs", bar?.countBody ?? null, open && bar ? { scope, key: fieldKey } : null);
	if (!bar) return null;
	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger asChild>
				<button
					type="button"
					aria-label={m.FILTER_BAR_QUICK_FILTER(column)}
					title={m.FILTER_BAR_QUICK_FILTER(column)}
					className="ml-1 inline-flex h-4 w-4 items-center justify-center rounded-sm text-stone-400 hover:text-stone-800 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-amber-500 dark:hover:text-stone-100"
				>
					<ListFilter className="h-3 w-3" aria-hidden />
				</button>
			</PopoverTrigger>
			<PopoverContent align="start" className="w-64 p-2 normal-case tracking-normal">
				{values.status === "loading" ? <p role="status" className="text-xs text-stone-500">{m.FILTER_BAR_LOADING}</p> : null}
				{values.status === "error" ? <p role="alert" className="text-xs text-rose-700 dark:text-rose-300">{m.FILTER_BAR_COUNTS_FAILED}</p> : null}
				{values.status === "unsupported" ? <p className="text-xs text-stone-500">{m.FILTER_BAR_COUNTS_UNSUPPORTED}</p> : null}
				{values.status === "ready" && !values.items.length ? <p className="text-xs text-stone-500">{m.FILTER_BAR_NO_VALUES}</p> : null}
				<ul className="max-h-64 overflow-y-auto text-xs">
					{values.items.map((v) => (
						<li key={v.value} className="flex items-center justify-between gap-2 py-0.5">
							<FilterableValue scope={scope} fieldKey={fieldKey} value={v.value} className="font-mono" />
							<span className="shrink-0 tabular-nums text-stone-400">{m.FILTER_BAR_COUNT(v.count)}</span>
						</li>
					))}
				</ul>
			</PopoverContent>
		</Popover>
	);
}
