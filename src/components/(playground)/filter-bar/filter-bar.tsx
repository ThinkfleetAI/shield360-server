"use client";

// SHIELD: shared filter bar — one bar for Logs, Traces/Spans and Metrics.
// Each clause is a chip: click to edit it, × to remove it. A clause whose
// field this list does not have stays, shown as inactive, and applies again
// on a list that has the field. Shift+F opens the bar from anywhere on the
// page (not while typing). The older custom attribute filters on the page
// become chips here, so there is one place to see and change them.

import { useEffect, useRef, useState } from "react";
import { Plus, X } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import getMessage from "@/constants/messages";
import { useRootStore } from "@/store";
import { getFilterDetails, getUpdateFilter } from "@/selectors/filter";
import { clauseApplies, legacyCustomFiltersToClauses, MAX_FILTER_CLAUSES, type FilterClause } from "@/lib/platform/filter-query/model";
import { getQueryActions, useQueryActionsVersion } from "@/lib/platform/filter-query/actions";
import { useFilterBar } from "./filter-bar-context";
import ClauseEditor from "./clause-editor";
import { clauseLabel } from "./labels";

/** Whether a key event comes from a place a person types into. */
export function isTypingTarget(target: EventTarget | null): boolean {
	const el = target as HTMLElement | null;
	if (!el || typeof el.closest !== "function") return false;
	return !!el.closest("input, textarea, select, [contenteditable=''], [contenteditable='true'], [role='textbox']");
}

/** Shift+F, with no other modifier, outside a text field. */
export function isFilterShortcut(event: KeyboardEvent): boolean {
	return event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey && (event.key === "F" || event.key === "f") && !isTypingTarget(event.target);
}

export default function FilterBar() {
	const m = getMessage();
	const bar = useFilterBar();
	const filter = useRootStore(getFilterDetails);
	const updateFilter = useRootStore(getUpdateFilter);
	const [open, setOpen] = useState(false);
	const [editing, setEditing] = useState<number | null>(null);
	const addRef = useRef<HTMLButtonElement>(null);
	// SHIELD: query actions — render again when one is registered.
	useQueryActionsVersion();

	// Shift+F opens the bar to add a filter.
	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (!isFilterShortcut(event)) return;
			event.preventDefault();
			setEditing(null);
			setOpen(true);
			addRef.current?.focus();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, []);

	// The older attribute filters (from a saved view or an old link) become chips.
	const legacy = filter.selectedConfig?.customFilters;
	useEffect(() => {
		if (!bar || !legacy?.length) return;
		const moved = legacyCustomFiltersToClauses(legacy);
		updateFilter("selectedConfig", { customFilters: undefined, filterClauses: [...bar.clauses, ...moved].slice(0, MAX_FILTER_CLAUSES) });
		// Once per set of legacy filters.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [legacy]);

	if (!bar) return null;
	const { clauses, setClauses, signal, countBody, query } = bar;
	const actions = getQueryActions("filter-bar", { query });

	const save = (clause: FilterClause) => {
		const next = editing === null ? [...clauses, clause].slice(0, MAX_FILTER_CLAUSES) : clauses.map((c, i) => (i === editing ? clause : c));
		setClauses(next);
		setOpen(false);
		setEditing(null);
	};

	return (
		<div role="group" aria-label={m.FILTER_BAR_LABEL} className="mb-3 flex min-w-0 flex-wrap items-center gap-1.5" data-filter-bar>
			{clauses.map((clause, index) => {
				const label = clauseLabel(clause);
				const inactive = !clauseApplies(clause, signal);
				return (
					<span
						key={`${index}:${clause.scope}:${clause.key}:${clause.op}`}
						data-inactive={inactive || undefined}
						title={inactive ? m.FILTER_BAR_INACTIVE : undefined}
						className={`inline-flex max-w-full items-center rounded-md border text-xs ${
							inactive
								? "border-dashed border-stone-300 bg-stone-50 text-stone-400 line-through decoration-stone-300 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-500"
								: "border-stone-200 bg-white text-stone-700 dark:border-stone-700 dark:bg-stone-950 dark:text-stone-200"
						}`}
					>
						<Popover open={open && editing === index} onOpenChange={(o) => { setOpen(o); setEditing(o ? index : null); }}>
							<PopoverTrigger asChild>
								<button type="button" className="min-w-0 truncate px-2 py-1 text-left hover:bg-stone-100 dark:hover:bg-stone-800" aria-label={m.FILTER_BAR_EDIT(label)}>
									{label}
								</button>
							</PopoverTrigger>
							<PopoverContent align="start" className="w-80 p-2">
								{open && editing === index ? (
									<ClauseEditor signal={signal} countBody={countBody} initial={clause} onDone={save} onCancel={() => { setOpen(false); setEditing(null); }} />
								) : null}
							</PopoverContent>
						</Popover>
						<button
							type="button"
							onClick={() => setClauses(clauses.filter((_, i) => i !== index))}
							aria-label={m.FILTER_BAR_REMOVE(label)}
							title={m.FILTER_BAR_REMOVE(label)}
							className="border-l border-inherit px-1 py-1 text-stone-400 hover:text-rose-600 dark:hover:text-rose-400"
						>
							<X className="h-3 w-3" aria-hidden />
						</button>
					</span>
				);
			})}
			<Popover open={open && editing === null} onOpenChange={(o) => { setOpen(o); setEditing(null); }}>
				<PopoverTrigger asChild>
					<Button
						ref={addRef}
						type="button"
						variant="outline"
						size="sm"
						className="h-7 gap-1 text-xs"
						disabled={clauses.length >= MAX_FILTER_CLAUSES}
						aria-keyshortcuts="Shift+F"
						data-filter-bar-add
					>
						<Plus className="h-3.5 w-3.5" aria-hidden />
						{m.FILTER_BAR_ADD}
						<kbd className="ml-1 hidden rounded-sm border border-stone-200 px-1 text-[10px] text-stone-400 sm:inline dark:border-stone-700">{m.FILTER_BAR_SHORTCUT_HINT}</kbd>
					</Button>
				</PopoverTrigger>
				<PopoverContent align="start" className="w-80 p-2">
					{open && editing === null ? <ClauseEditor signal={signal} countBody={countBody} onDone={save} onCancel={() => setOpen(false)} /> : null}
				</PopoverContent>
			</Popover>
			{clauses.length ? (
				<Button type="button" variant="ghost" size="sm" className="h-7 text-xs text-stone-500" onClick={() => setClauses([])}>
					{m.FILTER_BAR_CLEAR}
				</Button>
			) : null}
			{actions.map((action) => {
				// SHIELD: query actions — an action the caller may not take says why instead of acting.
				const reason = action.disabledReason?.({ query }) ?? null;
				return (
					<Button
						key={action.id}
						type="button"
						variant="outline"
						size="sm"
						className={`h-7 text-xs ${reason ? "cursor-not-allowed opacity-60" : ""}`}
						aria-disabled={reason ? true : undefined}
						title={reason || undefined}
						onClick={() => (reason ? undefined : action.run({ query }))}
					>
						{action.label}
					</Button>
				);
			})}
		</div>
	);
}
