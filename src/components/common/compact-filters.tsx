"use client";

import type { ReactNode } from "react";
import { ListFilter, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import getMessage from "@/constants/messages";
import { cn } from "@/lib/utils";

// SHIELD: compact filters — one line of filters: the pick-lists inline at
// their own width, the free-text fields behind "More filters", and each
// filter in use as a chip that clears it. Pages keep their own state and
// apply/clear logic; this is only the layout. (Telemetry lists use the field
// filter bar in components/(playground)/filter-bar instead.)

/** The style of a pick-list in the bar: compact, as wide as its choice. */
export const FILTER_SELECT_CLASSES =
	"h-8 w-auto max-w-56 truncate rounded-md border border-stone-200 bg-white pl-2 pr-7 text-xs text-stone-900 dark:border-stone-800 dark:bg-stone-950 dark:text-stone-100";

export function CompactFilters({ label, children, trailing, className }: { label: string; children: ReactNode; trailing?: ReactNode; className?: string }) {
	return (
		<div role="group" aria-label={label} className={cn("flex flex-wrap items-center gap-2", className)}>
			{children}
			{trailing ? <div className="ml-auto flex items-center gap-2">{trailing}</div> : null}
		</div>
	);
}

/**
 * The free-text filters, in a popover. `active` is how many are in use (shown
 * on the button); `onApply` runs on the Apply button and on Enter in a field.
 */
export function MoreFilters({ active, children, onApply }: { active: number; children: ReactNode; onApply: () => void }) {
	const m = getMessage();
	return (
		<Popover>
			<PopoverTrigger asChild>
				<Button size="sm" variant="outline" className="h-8 gap-1.5 text-xs">
					<ListFilter className="h-3.5 w-3.5" aria-hidden />
					{m.COMPACT_FILTERS_MORE}
					{active ? <span className="rounded-full bg-stone-900 px-1.5 text-[10px] leading-4 text-white dark:bg-stone-100 dark:text-stone-900">{active}</span> : null}
				</Button>
			</PopoverTrigger>
			<PopoverContent align="start" className="w-[28rem] max-w-[calc(100vw-2rem)] p-3">
				<form
					onSubmit={(e) => {
						e.preventDefault();
						onApply();
					}}
					className="flex flex-col gap-3"
				>
					<div className="grid grid-cols-2 gap-2">{children}</div>
					<div className="flex justify-end">
						<Button type="submit" size="sm" className="h-8 text-xs">
							{m.RUNTIME_FILTER_APPLY}
						</Button>
					</div>
				</form>
			</PopoverContent>
		</Popover>
	);
}

/** One labelled text field inside MoreFilters. */
export function MoreFiltersField({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
	return (
		<label className="flex flex-col gap-1 text-[11px] font-medium text-stone-500 dark:text-stone-400">
			{label}
			<input
				aria-label={label}
				value={value}
				onChange={(e) => onChange(e.target.value)}
				className="h-8 rounded-md border border-stone-200 bg-white px-2 text-xs text-stone-900 dark:border-stone-800 dark:bg-stone-950 dark:text-stone-100"
			/>
		</label>
	);
}

/** A filter in use: "Label: value ×". */
export function FilterChip({ label, value, onClear }: { label: string; value: string; onClear: () => void }) {
	const m = getMessage();
	return (
		<span className="inline-flex h-7 max-w-64 items-center gap-1 rounded-full border border-stone-200 bg-stone-50 pl-2.5 pr-1 text-xs text-stone-700 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-200">
			<span className="text-stone-500 dark:text-stone-400">{label}:</span>
			<span className="truncate font-medium">{value}</span>
			<button type="button" onClick={onClear} aria-label={m.FILTER_BAR_REMOVE(label)} className="rounded-full p-0.5 hover:bg-stone-200 dark:hover:bg-stone-700">
				<X className="h-3 w-3" aria-hidden />
			</button>
		</span>
	);
}
