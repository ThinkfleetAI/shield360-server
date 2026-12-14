"use client";

// SHIELD: shared filter bar — a value with + (show only this) and − (hide
// this) on hover or focus. Outside a list with a filter bar it is the value
// alone. The buttons are siblings of the value, never inside another control.

import type { ReactNode } from "react";
import { Minus, Plus } from "lucide-react";
import getMessage from "@/constants/messages";
import type { FilterScope } from "@/lib/platform/filter-query/model";
import { MAX_FILTER_VALUE } from "@/lib/platform/filter-query/model";
import { useFilterBar } from "./filter-bar-context";

export default function FilterableValue({
	scope,
	fieldKey,
	value,
	children,
	className = "",
}: {
	scope: FilterScope;
	fieldKey: string;
	value: string;
	children?: ReactNode;
	className?: string;
}) {
	const m = getMessage();
	const bar = useFilterBar();
	const content = children ?? value;
	// Nothing to filter on: no bar, or a value too long (or empty) to be one.
	if (!bar || !value || value.length > MAX_FILTER_VALUE) return <span className={className}>{content}</span>;
	const target = { scope, key: fieldKey, value };
	const state = bar.stateOf(target);
	const button =
		"inline-flex h-5 w-5 items-center justify-center rounded-sm border border-stone-200 bg-white text-stone-500 hover:text-stone-900 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-amber-500 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-400 dark:hover:text-stone-100";
	return (
		<span className={`group/fv relative inline-flex min-w-0 max-w-full items-center gap-1 ${className}`} data-filter-state={state || undefined}>
			<span className="min-w-0 break-all">{content}</span>
			<span className="inline-flex shrink-0 gap-0.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover/fv:opacity-100">
				<button type="button" className={button} aria-label={m.FILTER_BAR_INCLUDE(value)} title={m.FILTER_BAR_INCLUDE(value)} aria-pressed={state === "include"} onClick={() => bar.applyValue(target, "include")}>
					<Plus className="h-3 w-3" aria-hidden />
				</button>
				<button type="button" className={button} aria-label={m.FILTER_BAR_EXCLUDE(value)} title={m.FILTER_BAR_EXCLUDE(value)} aria-pressed={state === "exclude"} onClick={() => bar.applyValue(target, "exclude")}>
					<Minus className="h-3 w-3" aria-hidden />
				</button>
			</span>
		</span>
	);
}
