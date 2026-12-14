"use client";

import { useState } from "react";
import getMessage from "@/constants/messages";
import { cn } from "@/lib/utils";

// SHIELD: faceted lists — the count sidebar beside a long security list. Each
// group is a facet (severity, status, layer, app, time); each value shows how
// many rows choosing it would show, and a click filters the list (a second
// click, or "All", clears it). The page computes the counts from the rows it
// already read (lib/ui/facets.ts) or from the same answer's aggregates, so a
// facet never costs a query of its own. Presentation only.

/** count null: not known from what was read (shown as a dash; the value still filters). */
export type FacetSidebarValue = { value: string; label: string; count: number | null };
export type FacetSidebarGroup = {
	key: string;
	label: string;
	/** Rows the other facets leave: the "All" line. Absent: no "All" line. */
	total?: number;
	values: FacetSidebarValue[];
	/** The selected value, if any. */
	selected?: string;
	/** Not clickable (the source cannot filter by it); the counts still show. */
	disabled?: boolean;
};

const LIMIT = 8;
const ROW = "flex w-full items-center justify-between gap-2 rounded-sm px-2 py-1 text-left text-xs transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-stone-950 dark:focus-visible:ring-stone-300";
const ROW_ON = "bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900";
const ROW_OFF = "text-stone-700 hover:bg-stone-100 dark:text-stone-300 dark:hover:bg-stone-800";
const ROW_DISABLED = "cursor-default text-stone-500 dark:text-stone-400";

function Group({ group, onToggle, onClear }: { group: FacetSidebarGroup; onToggle: (key: string, value: string) => void; onClear: (key: string) => void }) {
	const m = getMessage();
	const [all, setAll] = useState(false);
	const values = all ? group.values : group.values.slice(0, LIMIT);
	// The selected value stays visible even past the limit.
	const hidden = !all && group.selected && !values.some((v) => v.value === group.selected) ? group.values.filter((v) => v.value === group.selected) : [];
	const shown = [...values, ...hidden];
	return (
		<div role="group" aria-label={group.label} className="flex flex-col gap-0.5" data-testid={`facet-${group.key}`}>
			<div className="px-2 pb-1 text-[11px] font-semibold uppercase tracking-wide text-stone-500 dark:text-stone-400">{group.label}</div>
			{group.total !== undefined ? (
				<button type="button" aria-pressed={!group.selected} disabled={group.disabled} onClick={() => onClear(group.key)} className={cn(ROW, group.disabled ? ROW_DISABLED : !group.selected ? ROW_ON : ROW_OFF)}>
					<span>{m.FACETS_ALL}</span>
					<span className="tabular-nums opacity-80">{group.total.toLocaleString()}</span>
				</button>
			) : null}
			{shown.length ? (
				shown.map((v) => {
					const selected = group.selected === v.value;
					const empty = v.count === 0 && !selected;
					return (
						<button
							key={v.value}
							type="button"
							aria-pressed={selected}
							disabled={group.disabled || empty}
							onClick={() => onToggle(group.key, v.value)}
							aria-label={m.FACETS_VALUE_ARIA(group.label, v.label, v.count)}
							className={cn(ROW, group.disabled || empty ? ROW_DISABLED : selected ? ROW_ON : ROW_OFF)}
						>
							<span className="truncate" title={v.label}>
								{v.label}
							</span>
							<span className="tabular-nums opacity-80">{v.count === null ? "—" : v.count.toLocaleString()}</span>
						</button>
					);
				})
			) : (
				<p className="px-2 text-xs text-stone-500 dark:text-stone-400">{m.FACETS_NONE}</p>
			)}
			{group.values.length > LIMIT ? (
				<button type="button" onClick={() => setAll((v) => !v)} className="px-2 py-0.5 text-left text-[11px] font-medium text-sky-700 hover:underline dark:text-sky-400">
					{all ? m.FACETS_SHOW_FEWER : m.FACETS_SHOW_ALL(group.values.length)}
				</button>
			) : null}
		</div>
	);
}

/**
 * The sidebar. `loading` shows placeholders; `error` a line in place of the
 * counts (the list says what failed); `onClearAll` appears once anything is
 * selected.
 */
export default function FacetSidebar({
	label,
	groups,
	onToggle,
	onClear,
	onClearAll,
	loading = false,
	error,
	className,
}: {
	label: string;
	groups: FacetSidebarGroup[];
	onToggle: (key: string, value: string) => void;
	onClear: (key: string) => void;
	onClearAll?: () => void;
	loading?: boolean;
	error?: string;
	className?: string;
}) {
	const m = getMessage();
	const active = groups.some((g) => g.selected !== undefined);
	return (
		<aside aria-label={label} className={cn("flex w-full shrink-0 flex-col gap-4 rounded-md border border-stone-200 p-2 lg:w-56 dark:border-stone-800", className)} data-testid="facet-sidebar">
			<div className="flex items-center justify-between px-2 pt-1">
				<span className="text-xs font-semibold text-stone-900 dark:text-stone-100">{label}</span>
				{active && onClearAll ? (
					<button type="button" onClick={onClearAll} className="text-[11px] font-medium text-sky-700 hover:underline dark:text-sky-400">
						{m.FACETS_CLEAR}
					</button>
				) : null}
			</div>
			{loading ? (
				<div className="flex flex-col gap-2 px-2" aria-busy="true">
					{[0, 1, 2, 3].map((i) => (
						<div key={i} className="h-4 animate-pulse rounded-sm bg-stone-100 dark:bg-stone-800" />
					))}
				</div>
			) : error ? (
				<p role="status" className="px-2 text-xs text-stone-500 dark:text-stone-400">
					{error}
				</p>
			) : (
				groups.map((g) => <Group key={g.key} group={g} onToggle={onToggle} onClear={onClear} />)
			)}
		</aside>
	);
}
