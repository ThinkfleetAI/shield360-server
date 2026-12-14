"use client";

// SHIELD: traces explorer — the facet sidebar beside the traces list: status
// (OK and errors, both counted), duration bounds with quick picks from the
// spans' own p90 and p99, service, operation, HTTP status and route. Each
// selection filters the list, its chart and the other facets; selecting it
// again clears it.

import { useEffect, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { Input } from "@/components/ui/input";
import getMessage from "@/constants/messages";
import { useRootStore } from "@/store";
import { getFilterDetails, getUpdateFilter } from "@/selectors/filter";
import { cleanDuration, type TraceStatus } from "@/lib/platform/traces/explore-filters";
// SHIELD: shared filter bar — an attribute facet value is an `is` clause, shown as a chip in the bar.
import type { FilterClause } from "@/lib/platform/filter-query/model";

export type TraceFacetData = {
	facets: Record<string, { value: string; count: number }[]>;
	duration: { p50: number | null; p90: number | null; p99: number | null; max: number | null } | null;
	unsupported?: boolean;
};


const ATTRIBUTE: Record<string, string> = { http_status: "http.response.status_code", http_route: "http.route" };
const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
const ms = (v: number) => (v >= 1000 ? `${(v / 1000).toFixed(v >= 10_000 ? 0 : 1)} s` : `${Math.round(v)} ms`);

/** The statuses the list shows: the choice, or OK alone when none was made (the list's default). */
export function shownStatuses(statuses: unknown): TraceStatus[] {
	const list = Array.isArray(statuses) ? statuses.filter((s): s is TraceStatus => s === "ok" || s === "error") : [];
	return list.length ? list : ["ok"];
}

export function toggleStatus(statuses: unknown, status: TraceStatus): TraceStatus[] | undefined {
	const shown = shownStatuses(statuses);
	const next = shown.includes(status) ? shown.filter((s) => s !== status) : [...shown, status];
	// None left, or back to the default: the list's own default.
	if (!next.length || (next.length === 1 && next[0] === "ok")) return undefined;
	return next;
}

function Group({ title, children, open: initial = true }: { title: string; children: React.ReactNode; open?: boolean }) {
	const [open, setOpen] = useState(initial);
	return (
		<div className="border-b border-stone-200 py-2 last:border-b-0 dark:border-stone-800">
			<button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex w-full items-center gap-1 text-left text-xs font-semibold text-stone-700 dark:text-stone-200">
				{open ? <ChevronDown className="h-3.5 w-3.5" aria-hidden /> : <ChevronRight className="h-3.5 w-3.5" aria-hidden />}
				{title}
			</button>
			{open ? <div className="mt-1.5">{children}</div> : null}
		</div>
	);
}

function ValueRow({ label, count, total, on, onClick, title }: { label: React.ReactNode; count: number; total: number; on: boolean; onClick: () => void; title: string }) {
	return (
		<button
			type="button"
			onClick={onClick}
			aria-pressed={on}
			title={title}
			className={`relative flex w-full items-center gap-2 overflow-hidden rounded-sm px-1.5 py-1 text-left text-xs ${on ? "bg-sky-50 text-sky-900 dark:bg-sky-950/60 dark:text-sky-100" : "text-stone-700 hover:bg-stone-100 dark:text-stone-300 dark:hover:bg-stone-800"}`}
		>
			<span aria-hidden className="absolute inset-y-0 left-0 bg-stone-200/50 dark:bg-stone-700/30" style={{ width: `${Math.max(2, (count / (total || 1)) * 100)}%` }} />
			<input type="checkbox" readOnly checked={on} tabIndex={-1} aria-hidden className="relative h-3 w-3 accent-sky-600" />
			<span className="relative min-w-0 flex-1 truncate font-mono">{label}</span>
			<span className="relative shrink-0 tabular-nums text-stone-500 dark:text-stone-400">{compact.format(count)}</span>
		</button>
	);
}

export default function TraceFacets({ data, loading, scopedToApp }: { data: TraceFacetData | null; loading: boolean; scopedToApp: boolean }) {
	const m = getMessage();
	const filter = useRootStore(getFilterDetails);
	const updateFilter = useRootStore(getUpdateFilter);
	const selected = filter.selectedConfig || {};
	const clauses: FilterClause[] = Array.isArray(selected.filterClauses) ? selected.filterClauses : [];
	const isAttr = (c: FilterClause, key: string) => c.scope === "attribute" && c.key === key && c.op === "is";
	const statuses = shownStatuses(selected.statuses);
	const range = cleanDuration(selected.durationMs) || {};
	const [minText, setMinText] = useState(range.minMs?.toString() ?? "");
	const [maxText, setMaxText] = useState(range.maxMs?.toString() ?? "");
	useEffect(() => {
		setMinText(range.minMs?.toString() ?? "");
		setMaxText(range.maxMs?.toString() ?? "");
		// Follow a range set elsewhere (a quick pick, Clear Filters).
	}, [range.minMs, range.maxMs]);

	const setDuration = (minMs?: number, maxMs?: number) => updateFilter("selectedConfig", { durationMs: cleanDuration({ minMs, maxMs }) ?? undefined });
	const toggleList = (field: "services" | "spanNames", value: string) => {
		const list: string[] = Array.isArray(selected[field]) ? selected[field] : [];
		const next = list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
		updateFilter("selectedConfig", { [field]: next.length ? next : undefined });
	};
	const attrOn = (key: string, value: string) => clauses.some((c) => isAttr(c, key) && c.values.includes(value));
	const toggleAttr = (key: string, value: string) => {
		const on = attrOn(key, value);
		const rest = clauses.filter((c) => !isAttr(c, key));
		updateFilter("selectedConfig", { filterClauses: on ? rest : [...rest, { scope: "attribute", key, op: "is", values: [value] }] });
	};
	const values = (facet: string) => data?.facets?.[facet] || [];
	const total = (facet: string) => values(facet).reduce((n, v) => n + v.count, 0);
	const statusCount = (s: string) => values("status").find((v) => v.value === s)?.count ?? 0;
	const d = data?.duration;

	return (
		<aside aria-label={m.TRACE_FACETS} className="flex w-full shrink-0 flex-col gap-2 lg:w-60">
			<div className={`rounded-md border border-stone-200 px-2 dark:border-stone-800 ${loading ? "opacity-60" : ""}`} aria-busy={loading}>
				{data?.unsupported ? (
					<p className="py-3 text-xs text-stone-500 dark:text-stone-400">{m.LOG_EXPLORER_FACETS_UNSUPPORTED}</p>
				) : (
					<>
						<Group title={m.TRACE_FACET_STATUS}>
							{(["ok", "error"] as const).map((s) => (
								<ValueRow
									key={s}
									label={<span className={s === "error" ? "text-rose-700 dark:text-rose-300" : ""}>{m.TRACE_FACET_STATUS_LABELS[s]}</span>}
									count={statusCount(s)}
									total={statusCount("ok") + statusCount("error")}
									on={statuses.includes(s)}
									title={m.TRACE_FACET_TOGGLE(m.TRACE_FACET_STATUS_LABELS[s])}
									onClick={() => updateFilter("selectedConfig", { statuses: toggleStatus(selected.statuses, s) })}
								/>
							))}
						</Group>
						<Group title={m.TRACE_FACET_DURATION}>
							<form
								className="flex items-center gap-1"
								onSubmit={(e) => {
									e.preventDefault();
									setDuration(minText === "" ? undefined : Number(minText), maxText === "" ? undefined : Number(maxText));
								}}
							>
								<Input inputMode="numeric" value={minText} onChange={(e) => setMinText(e.target.value)} placeholder={m.TRACE_FACET_MIN} aria-label={m.TRACE_FACET_MIN_LABEL} className="h-7 px-1.5 text-xs" />
								<span className="text-xs text-stone-400">–</span>
								<Input inputMode="numeric" value={maxText} onChange={(e) => setMaxText(e.target.value)} placeholder={m.TRACE_FACET_MAX} aria-label={m.TRACE_FACET_MAX_LABEL} className="h-7 px-1.5 text-xs" />
								<button type="submit" className="rounded-sm border border-stone-200 px-1.5 py-1 text-[11px] font-medium hover:bg-stone-100 dark:border-stone-700 dark:hover:bg-stone-800">
									{m.TRACE_FACET_APPLY}
								</button>
							</form>
							<div className="mt-1.5 flex flex-wrap gap-1">
								{[
									d?.p90 != null ? { label: m.TRACE_FACET_SLOWER_THAN("p90", ms(d.p90)), min: Math.round(d.p90) } : null,
									d?.p99 != null ? { label: m.TRACE_FACET_SLOWER_THAN("p99", ms(d.p99)), min: Math.round(d.p99) } : null,
									{ label: m.TRACE_FACET_SLOWER_THAN("", "1 s"), min: 1000 },
								]
									.filter((x): x is { label: string; min: number } => !!x)
									.map((pick) => (
										<button key={pick.label} type="button" onClick={() => setDuration(pick.min, undefined)} className="rounded-sm bg-stone-100 px-1.5 py-0.5 text-[11px] text-stone-700 hover:bg-stone-200 dark:bg-stone-800 dark:text-stone-300 dark:hover:bg-stone-700">
											{pick.label}
										</button>
									))}
								{range.minMs !== undefined || range.maxMs !== undefined ? (
									<button type="button" onClick={() => setDuration(undefined, undefined)} className="rounded-sm px-1.5 py-0.5 text-[11px] text-sky-700 hover:underline dark:text-sky-400">
										{m.TRACE_FACET_CLEAR_DURATION}
									</button>
								) : null}
							</div>
						</Group>
						{(
							[
								...(scopedToApp ? [] : [["service", m.TRACE_FACET_SERVICE] as const]),
								["operation", m.TRACE_FACET_OPERATION] as const,
								["http_status", m.TRACE_FACET_HTTP_STATUS] as const,
								["http_route", m.TRACE_FACET_HTTP_ROUTE] as const,
							] as const
						).map(([facet, title]) =>
							values(facet).length ? (
								<Group key={facet} title={title}>
									{values(facet).map(({ value, count }) => {
										const on =
											facet === "service"
												? (selected.services || []).includes(value)
												: facet === "operation"
													? (selected.spanNames || []).includes(value)
													: attrOn(ATTRIBUTE[facet], value);
										return (
											<ValueRow
												key={value}
												label={value}
												count={count}
												total={total(facet)}
												on={on}
												title={m.TRACE_FACET_TOGGLE(`${title}: ${value}`)}
												onClick={() => (facet === "service" ? toggleList("services", value) : facet === "operation" ? toggleList("spanNames", value) : toggleAttr(ATTRIBUTE[facet], value))}
											/>
										);
									})}
								</Group>
							) : null
						)}
						{!loading && !values("operation").length && !values("status").length ? <p className="py-3 text-xs text-stone-500 dark:text-stone-400">{m.LOG_EXPLORER_FACETS_EMPTY}</p> : null}
					</>
				)}
			</div>
		</aside>
	);
}
