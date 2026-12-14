"use client";

// SHIELD: query actions — the filter bar's clauses on a log or span rule made
// from a query ("Create alert rule"). Shown as the bar shows them; each can
// be removed. The server checks them again when the rule is saved.

import { X } from "lucide-react";
import getMessage from "@/constants/messages";
import type { FilterClause } from "@/lib/platform/filter-query/model";
import { clauseLabel } from "@/components/(playground)/filter-bar/labels";

type Params = Record<string, unknown>;

export default function RuleClausesField({ params, onChange }: { params: Params; onChange: (p: Params) => void }) {
	const m = getMessage();
	const clauses = Array.isArray(params.clauses) ? (params.clauses as FilterClause[]) : [];
	if (!clauses.length) return null;
	return (
		<fieldset className="space-y-1 text-sm">
			<legend className="font-medium text-stone-800 dark:text-stone-200">{m.ALERTS_RULE_QUERY_CLAUSES}</legend>
			<p className="text-xs text-stone-500 dark:text-stone-400">{m.ALERTS_RULE_QUERY_CLAUSES_HELP}</p>
			<ul className="flex flex-wrap gap-1.5">
				{clauses.map((clause, index) => {
					const label = clauseLabel(clause);
					return (
						<li key={`${index}:${label}`} className="inline-flex max-w-full items-center rounded-md border border-stone-200 bg-white text-xs text-stone-700 dark:border-stone-700 dark:bg-stone-950 dark:text-stone-200">
							<span className="min-w-0 truncate px-2 py-1">{label}</span>
							<button
								type="button"
								onClick={() => onChange({ ...params, clauses: clauses.filter((_, i) => i !== index) })}
								aria-label={m.FILTER_BAR_REMOVE(label)}
								title={m.FILTER_BAR_REMOVE(label)}
								className="border-l border-inherit px-1 py-1 text-stone-400 hover:text-rose-600 dark:hover:text-rose-400"
							>
								<X className="h-3 w-3" aria-hidden />
							</button>
						</li>
					);
				})}
			</ul>
		</fieldset>
	);
}
