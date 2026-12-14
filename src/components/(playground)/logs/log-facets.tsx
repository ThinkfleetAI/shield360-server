"use client";

// SHIELD: log explorer — the facet sidebar. Each facet lists its commonest
// values in the current window and filters, with a count; selecting a value
// filters the list, the chart and the other facets to it, and selecting it
// again clears it. Levels and sources use the list's own filters; host,
// environment and log fields are attribute equality filters
// (selectedConfig.filterClauses), the same the filter bar sets.

import { useMemo, useState } from "react";
import { ChevronDown, ChevronRight, Search } from "lucide-react";
import { Input } from "@/components/ui/input";
import getMessage from "@/constants/messages";
import { useRootStore } from "@/store";
import { getFilterDetails, getUpdateFilter } from "@/selectors/filter";
import { logSeverityBadgeClass, logSeverityLevel } from "@/lib/platform/logs/severity";
import type { CustomFilterAttributeType } from "@/types/store/filter";
// SHIELD: shared filter bar — a facet value is an `is` clause, shown as a chip in the bar.
import type { FilterClause, FilterScope } from "@/lib/platform/filter-query/model";

export type FacetValue = { value: string; count: number };
export type FacetData = {
	facets: Record<string, FacetValue[]>;
	fields: Record<string, FacetValue[]>;
	unsupported?: boolean;
};

const scopeOf = (type: CustomFilterAttributeType): FilterScope => (type === "ResourceAttributes" ? "resource" : "attribute");

/** Where each fixed facet's selection lives. */
const ATTRIBUTE_FACETS: Record<string, { type: CustomFilterAttributeType; key: string }> = {
	host: { type: "ResourceAttributes", key: "host.name" },
	environment: { type: "ResourceAttributes", key: "deployment.environment" },
};

const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });

export function useFacetSelection() {
	const filter = useRootStore(getFilterDetails);
	const updateFilter = useRootStore(getUpdateFilter);
	const selected = filter.selectedConfig || {};
	const clauses: FilterClause[] = Array.isArray(selected.filterClauses) ? selected.filterClauses : [];
	const isField = (c: FilterClause, attribute: { type: CustomFilterAttributeType; key: string }) => c.scope === scopeOf(attribute.type) && c.key === attribute.key && c.op === "is";

	const isOn = (facet: string, value: string, attribute?: { type: CustomFilterAttributeType; key: string }): boolean => {
		if (facet === "severity") return (selected.severities || []).map((s: string) => s.toLowerCase()).includes(value.toLowerCase());
		if (facet === "source") return (selected.logSources || []).includes(value);
		if (facet === "service") return (selected.services || []).includes(value);
		if (!attribute) return false;
		return clauses.some((c) => isField(c, attribute) && c.values.includes(value));
	};

	const toggleList = (field: "severities" | "logSources" | "services", value: string) => {
		const list: string[] = Array.isArray(selected[field]) ? selected[field] : [];
		const next = list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
		updateFilter("selectedConfig", { [field]: next.length ? next : undefined });
	};

	const toggle = (facet: string, value: string, attribute?: { type: CustomFilterAttributeType; key: string }) => {
		if (facet === "severity") return toggleList("severities", value);
		if (facet === "source") return toggleList("logSources", value);
		if (facet === "service") return toggleList("services", value);
		if (!attribute) return;
		const on = isOn(facet, value, attribute);
		// One value per field: picking another replaces it, picking the same clears it.
		const rest = clauses.filter((c) => !isField(c, attribute));
		updateFilter("selectedConfig", { filterClauses: on ? rest : [...rest, { scope: scopeOf(attribute.type), key: attribute.key, op: "is", values: [value] }] });
	};

	return { isOn, toggle };
}

function FacetGroup({
	title,
	values,
	facet,
	attribute,
	defaultOpen,
}: {
	title: string;
	values: FacetValue[];
	facet: string;
	attribute?: { type: CustomFilterAttributeType; key: string };
	defaultOpen: boolean;
}) {
	const m = getMessage();
	const [open, setOpen] = useState(defaultOpen);
	const { isOn, toggle } = useFacetSelection();
	const total = values.reduce((n, v) => n + v.count, 0) || 1;
	return (
		<div className="border-b border-stone-200 py-2 last:border-b-0 dark:border-stone-800">
			<button
				type="button"
				onClick={() => setOpen((o) => !o)}
				aria-expanded={open}
				className="flex w-full items-center gap-1 text-left text-xs font-semibold text-stone-700 dark:text-stone-200"
			>
				{open ? <ChevronDown className="h-3.5 w-3.5" aria-hidden /> : <ChevronRight className="h-3.5 w-3.5" aria-hidden />}
				<span className="truncate">{title}</span>
			</button>
			{open ? (
				<ul className="mt-1.5 space-y-0.5">
					{values.map(({ value, count }) => {
						const on = isOn(facet, value, attribute);
						return (
							<li key={value}>
								<button
									type="button"
									onClick={() => toggle(facet, value, attribute)}
									aria-pressed={on}
									title={on ? m.LOG_EXPLORER_FACET_CLEAR(title) : m.LOG_EXPLORER_FACET_FILTER(title, value)}
									className={`group relative flex w-full items-center gap-2 overflow-hidden rounded px-1.5 py-1 text-left text-xs ${
										on ? "bg-sky-50 text-sky-900 dark:bg-sky-950/60 dark:text-sky-100" : "text-stone-700 hover:bg-stone-100 dark:text-stone-300 dark:hover:bg-stone-800"
									}`}
								>
									{/* The share of lines with this value, as a faint bar behind the row. */}
									<span aria-hidden className="absolute inset-y-0 left-0 bg-stone-200/50 dark:bg-stone-700/30" style={{ width: `${Math.max(2, (count / total) * 100)}%` }} />
									<input type="checkbox" readOnly checked={on} tabIndex={-1} aria-hidden className="relative h-3 w-3 accent-sky-600" />
									{facet === "severity" ? (
										<span className={`relative rounded-sm px-1 py-0.5 text-[10px] font-medium uppercase ${logSeverityBadgeClass(logSeverityLevel(value))}`}>{value}</span>
									) : (
										<span className="relative min-w-0 flex-1 truncate font-mono">{value}</span>
									)}
									<span className="relative ml-auto shrink-0 tabular-nums text-stone-500 dark:text-stone-400">{compact.format(count)}</span>
								</button>
							</li>
						);
					})}
				</ul>
			) : null}
		</div>
	);
}

export default function LogFacets({ data, loading, scopedToApp }: { data: FacetData | null; loading: boolean; scopedToApp: boolean }) {
	const m = getMessage();
	const [find, setFind] = useState("");
	const needle = find.trim().toLowerCase();
	const fixed = useMemo(
		() =>
			Object.keys(m.LOG_EXPLORER_FACET_LABELS)
				// On an app's page the service is the app: no facet for it.
				.filter((facet) => !(scopedToApp && facet === "service"))
				.map((facet) => ({ facet, title: m.LOG_EXPLORER_FACET_LABELS[facet], values: data?.facets?.[facet] || [] }))
				.filter((g) => g.values.length && (!needle || g.title.toLowerCase().includes(needle))),
		[data, m, needle, scopedToApp]
	);
	const fields = useMemo(
		() =>
			Object.entries(data?.fields || {})
				.filter(([key]) => !needle || key.toLowerCase().includes(needle))
				.sort((a, b) => b[1].reduce((n, v) => n + v.count, 0) - a[1].reduce((n, v) => n + v.count, 0)),
		[data, needle]
	);

	return (
		<aside aria-label={m.LOG_EXPLORER_FACETS} className="flex w-full shrink-0 flex-col gap-2 lg:w-60">
			<div className="relative">
				<Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-stone-400" aria-hidden />
				<Input value={find} onChange={(e) => setFind(e.target.value)} placeholder={m.LOG_EXPLORER_FACET_FIND} aria-label={m.LOG_EXPLORER_FACET_FIND} className="h-8 pl-7 text-xs" />
			</div>
			<div className={`rounded-md border border-stone-200 px-2 dark:border-stone-800 ${loading ? "opacity-60" : ""}`} aria-busy={loading}>
				{data?.unsupported ? (
					<p className="py-3 text-xs text-stone-500 dark:text-stone-400">{m.LOG_EXPLORER_FACETS_UNSUPPORTED}</p>
				) : !fixed.length && !fields.length ? (
					<p className="py-3 text-xs text-stone-500 dark:text-stone-400">{loading ? m.CHART_LOADING : m.LOG_EXPLORER_FACETS_EMPTY}</p>
				) : (
					<>
						{fixed.map((g) => (
							<FacetGroup key={g.facet} title={g.title} values={g.values} facet={g.facet} attribute={ATTRIBUTE_FACETS[g.facet]} defaultOpen />
						))}
						{fields.length ? (
							<p className="pb-1 pt-3 text-[11px] font-medium uppercase tracking-wide text-stone-500 dark:text-stone-400">{m.LOG_EXPLORER_FIELDS}</p>
						) : null}
						{fields.map(([key, values], i) => (
							<FacetGroup key={key} title={key} values={values} facet={`field:${key}`} attribute={{ type: "LogAttributes", key }} defaultOpen={i < 3} />
						))}
					</>
				)}
			</div>
		</aside>
	);
}
