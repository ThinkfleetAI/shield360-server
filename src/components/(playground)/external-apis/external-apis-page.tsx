"use client";

// SHIELD: external APIs — every third-party host the project's services call:
// calls, error rate, p50/p95/p99, the top status codes, who calls it and what
// it costs (an estimate, always labelled). Filter by range, calling service
// and hosts with errors; a row opens the host in a side panel. With no client
// spans yet, the page says how to get them.

import { useMemo, useState } from "react";
import { ArrowDown, ArrowUp, Loader2, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import getMessage from "@/constants/messages";
import { docsPageUrl } from "@/constants/documentation-links";
import type { ApmRange } from "@/lib/apm/shared";
import { fmtUsd } from "@/lib/external-apis/format";
import { EXTERNAL_API_RANGES, type ExternalApiRow, type ExternalApisOverview, type HostPrice } from "@/lib/external-apis/shared";
import AppPicker from "../apm/app-picker";
import RangePicker from "../apm/range-picker";
import { useApm } from "../apm/use-apm";
import { errorTone, fmtCount, fmtMs, fmtPct } from "../apm/format";
import CostCell from "./cost-cell";
import HostDetail from "./host-detail";
import PriceDialog, { type PriceTarget } from "./price-dialog";

export type SortKey = "host" | "calls" | "errorRate" | "p50" | "p95" | "p99" | "cost";

export function sortHosts(rows: ExternalApiRow[], key: SortKey, desc: boolean): ExternalApiRow[] {
	const val = (r: ExternalApiRow): number | string => (key === "host" ? r.host : key === "cost" ? (r.cost?.amount ?? -1) : (r[key] ?? -1));
	return [...rows].sort((a, b) => {
		const x = val(a);
		const y = val(b);
		const c = x < y ? -1 : x > y ? 1 : 0;
		return desc ? -c : c;
	});
}

export function overviewUrl(range: ApmRange, service: string | null, errorsOnly: boolean): string {
	const q = new URLSearchParams({ range });
	if (service) q.set("service", service);
	if (errorsOnly) q.set("errors", "1");
	return `/api/telemetry/external-apis?${q.toString()}`;
}

function EmptyState() {
	const m = getMessage();
	return (
		<div className="flex flex-col gap-2 rounded-md border border-dashed border-stone-300 p-6 text-sm text-stone-600 dark:border-stone-700 dark:text-stone-300">
			<h2 className="font-semibold text-stone-900 dark:text-stone-100">{m.EXTERNAL_API_EMPTY_TITLE}</h2>
			<p>{m.EXTERNAL_API_EMPTY_BODY}</p>
			<p>
				{m.EXTERNAL_API_EMPTY_STEP} <code className="rounded-sm bg-stone-100 px-1.5 py-0.5 font-mono text-xs dark:bg-stone-800">{m.EXTERNAL_API_EMPTY_COMMAND}</code>
			</p>
			<a href={docsPageUrl("latest/sdk/zero-code-setup")} target="_blank" rel="noreferrer" className="text-xs font-medium text-sky-700 hover:underline dark:text-sky-400">
				{m.EXTERNAL_API_EMPTY_DOCS}
			</a>
		</div>
	);
}

export default function ExternalApisPage() {
	const m = getMessage();
	const [range, setRange] = useState<ApmRange>("1h");
	const [service, setService] = useState<string | null>(null);
	const [errorsOnly, setErrorsOnly] = useState(false);
	const [find, setFind] = useState("");
	// SHIELD: drill-down (E8) — ?host= opens that host's detail (the command center links here).
	const [open, setOpen] = useState<string | null>(() => {
		const host = typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("host");
		return host && /^[A-Za-z0-9.:_-]{1,253}$/.test(host) ? host : null;
	});
	const [pricing, setPricing] = useState<PriceTarget | null>(null);
	const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: "calls", desc: true });
	const { data, error, loading, retry } = useApm<ExternalApisOverview>(overviewUrl(range, service, errorsOnly));
	const canPrice = Boolean(data?.canManagePrices && data.costs !== "denied");
	const prices = useApm<{ prices: HostPrice[] }>(canPrice ? "/api/telemetry/external-apis/prices" : null);
	const priceOf = useMemo(() => new Map((prices.data?.prices || []).map((p) => [p.host, p])), [prices.data]);
	const showCost = Boolean(data && data.costs !== "denied");
	const filtered = Boolean(service || errorsOnly);

	const rows = useMemo(() => {
		const needle = find.trim().toLowerCase();
		const list = (data?.hosts || []).filter((r) => !needle || r.host.includes(needle) || r.services.some((s) => s.toLowerCase().includes(needle)));
		return sortHosts(list, sort.key, sort.desc);
	}, [data, find, sort]);
	const totalCost = useMemo(() => (data?.hosts || []).reduce((n, r) => n + (r.cost?.amount ?? 0), 0), [data]);

	const columns: { key: SortKey | null; label: string; align?: "right" }[] = [
		{ key: "host", label: m.EXTERNAL_API_COL_HOST },
		{ key: "calls", label: m.EXTERNAL_API_COL_CALLS, align: "right" },
		{ key: "errorRate", label: m.APM_COL_ERRORS, align: "right" },
		{ key: "p50", label: m.APM_COL_P50, align: "right" },
		{ key: "p95", label: m.APM_COL_P95, align: "right" },
		{ key: "p99", label: m.APM_COL_P99, align: "right" },
		{ key: null, label: m.EXTERNAL_API_COL_STATUS },
		{ key: null, label: m.EXTERNAL_API_COL_CALLERS },
		...(showCost ? [{ key: "cost" as const, label: m.EXTERNAL_API_COL_COST, align: "right" as const }] : []),
	];

	const openPrice = (r: ExternalApiRow) => {
		const p = priceOf.get(r.host);
		setPricing({ host: r.host, kind: r.kind, price: p?.price, unit: p?.unit, note: p?.note });
	};

	return (
		<section className="flex flex-col gap-3 p-4">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div>
					<h1 className="text-base font-semibold text-stone-900 dark:text-stone-100">{m.EXTERNAL_API_TITLE}</h1>
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.EXTERNAL_API_DESCRIPTION}</p>
				</div>
				<div className="flex flex-wrap items-center gap-2">
					<div className="relative w-48">
						<Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-stone-400" aria-hidden />
						<Input value={find} onChange={(e) => setFind(e.target.value)} placeholder={m.EXTERNAL_API_SEARCH} aria-label={m.EXTERNAL_API_SEARCH} className="h-8 pl-7 text-xs" />
					</div>
					<AppPicker value={service} onChange={(app) => setService(app?.service ?? null)} label={m.EXTERNAL_API_SERVICE_LABEL} />
					<label className="inline-flex items-center gap-1.5 text-xs text-stone-600 dark:text-stone-300">
						<Switch checked={errorsOnly} onCheckedChange={setErrorsOnly} aria-label={m.EXTERNAL_API_ERRORS_ONLY} />
						{m.EXTERNAL_API_ERRORS_ONLY}
					</label>
					<RangePicker value={range} options={EXTERNAL_API_RANGES} onChange={setRange} />
				</div>
			</div>

			{data && data.costs === "denied" ? <p className="text-xs text-stone-500 dark:text-stone-400">{m.EXTERNAL_API_COSTS_DENIED}</p> : null}
			{data && data.costs === "error" ? (
				<p role="status" className="text-xs text-amber-700 dark:text-amber-300">
					{m.EXTERNAL_API_COSTS_ERROR}
				</p>
			) : null}
			{showCost && data?.hosts.length ? (
				<div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-xs text-stone-500 dark:text-stone-400">
					<span className="font-medium text-stone-800 dark:text-stone-200">{m.EXTERNAL_API_TOTAL_COST(fmtUsd(totalCost))}</span>
					<span>{m.EXTERNAL_API_COST_NOTE}</span>
					{data.ledger && data.ledger.amount > 0 ? <span>{m.EXTERNAL_API_LEDGER(fmtUsd(data.ledger.covered), fmtUsd(data.ledger.amount))}</span> : null}
				</div>
			) : null}
			{data?.partial.length ? (
				<p role="status" className="text-xs text-amber-700 dark:text-amber-300">
					{m.APM_PARTIAL(data.partial.join(", "))}
				</p>
			) : null}

			{error ? (
				<div role="alert" className="flex items-center justify-between gap-2 rounded-md border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-200">
					<span>{error}</span>
					<Button size="sm" variant="outline" onClick={retry}>
						{m.APM_RETRY}
					</Button>
				</div>
			) : loading && !data ? (
				<div role="status" className="flex items-center justify-center gap-2 py-12 text-sm text-stone-500 dark:text-stone-400">
					<Loader2 className="h-4 w-4 animate-spin" aria-hidden />
					{m.CHART_LOADING}
				</div>
			) : !data?.hosts.length ? (
				filtered ? (
					<p className="rounded-md border border-dashed border-stone-300 p-6 text-center text-sm text-stone-500 dark:border-stone-700 dark:text-stone-400">{m.EXTERNAL_API_EMPTY_FILTERED}</p>
				) : (
					<EmptyState />
				)
			) : (
				<div className={`overflow-x-auto rounded-md border border-stone-200 dark:border-stone-800 ${loading ? "opacity-70" : ""}`} aria-busy={loading}>
					<table className="w-full text-sm">
						<thead className="bg-stone-50 dark:bg-stone-900">
							<tr>
								{columns.map((c) => {
									const active = c.key !== null && sort.key === c.key;
									return (
										<th
											key={c.label}
											scope="col"
											aria-sort={active ? (sort.desc ? "descending" : "ascending") : "none"}
											className={`px-3 py-2 text-xs font-medium text-stone-500 dark:text-stone-400 ${c.align === "right" ? "text-right" : "text-left"}`}
										>
											{c.key ? (
												<button
													type="button"
													title={m.APM_SORT_BY(c.label)}
													onClick={() => setSort((s) => ({ key: c.key!, desc: s.key === c.key ? !s.desc : c.key !== "host" }))}
													className="inline-flex items-center gap-1 hover:text-stone-900 dark:hover:text-stone-100"
												>
													{c.label}
													{active ? sort.desc ? <ArrowDown className="h-3 w-3" aria-hidden /> : <ArrowUp className="h-3 w-3" aria-hidden /> : null}
												</button>
											) : (
												c.label
											)}
										</th>
									);
								})}
							</tr>
						</thead>
						<tbody>
							{rows.length ? (
								rows.map((r) => (
									<tr key={r.host} className="border-t border-stone-100 hover:bg-stone-50 dark:border-stone-800 dark:hover:bg-stone-900/60">
										<td className="px-3 py-2">
											<button type="button" onClick={() => setOpen(r.host)} className="text-left font-medium text-stone-900 hover:underline dark:text-stone-100">
												{r.host}
											</button>
											{r.kind === "ai" ? (
												<span
													className="ml-2 rounded-sm border border-violet-200 bg-violet-50 px-1.5 py-0.5 text-[10px] font-medium text-violet-700 dark:border-violet-900 dark:bg-violet-950/50 dark:text-violet-300"
													title={m.EXTERNAL_API_KIND_AI_TITLE(r.provider)}
												>
													{m.EXTERNAL_API_KIND_AI}
												</span>
											) : null}
										</td>
										<td className="px-3 py-2 text-right tabular-nums">{fmtCount(r.calls)}</td>
										<td className={`px-3 py-2 text-right tabular-nums ${errorTone(r.errorRate)}`}>{fmtPct(r.errorRate, 2)}</td>
										<td className="px-3 py-2 text-right tabular-nums">{fmtMs(r.p50)}</td>
										<td className="px-3 py-2 text-right tabular-nums">{fmtMs(r.p95)}</td>
										<td className="px-3 py-2 text-right tabular-nums">{fmtMs(r.p99)}</td>
										<td className="px-3 py-2 text-xs">
											{r.statusCodes.length
												? r.statusCodes.map((s) => (
														<span key={s.code} className={`mr-1.5 tabular-nums ${Number(s.code) >= 400 ? "text-rose-600 dark:text-rose-400" : "text-stone-600 dark:text-stone-300"}`}>
															{s.code}
															<span className="text-stone-400"> ×{fmtCount(s.calls)}</span>
														</span>
													))
												: "—"}
										</td>
										<td className="max-w-56 truncate px-3 py-2 text-xs text-stone-600 dark:text-stone-300" title={r.services.join(", ")}>
											{r.services.slice(0, 2).join(", ")}
											{r.serviceCount > 2 ? <span className="text-stone-400"> {m.EXTERNAL_API_MORE_CALLERS(r.serviceCount - 2)}</span> : null}
										</td>
										{showCost ? (
											<td className="px-3 py-2 text-right">
												<div className="flex flex-col items-end gap-0.5">
													<CostCell cost={r.cost} />
													{canPrice && r.cost?.basis !== "usage" ? (
														<button type="button" onClick={() => openPrice(r)} className="text-[11px] font-medium text-sky-700 hover:underline dark:text-sky-400">
															{r.cost ? m.EXTERNAL_API_COST_EDIT : m.EXTERNAL_API_COST_SET}
														</button>
													) : null}
												</div>
											</td>
										) : null}
									</tr>
								))
							) : (
								<tr>
									<td colSpan={columns.length} className="px-3 py-6 text-center text-sm text-stone-500 dark:text-stone-400">
										{m.EXTERNAL_API_NO_MATCH}
									</td>
								</tr>
							)}
						</tbody>
					</table>
				</div>
			)}

			<HostDetail host={open} range={range} service={service} onClose={() => setOpen(null)} />
			<PriceDialog
				target={pricing}
				onClose={() => setPricing(null)}
				onSaved={() => {
					setPricing(null);
					retry();
					prices.retry();
				}}
			/>
		</section>
	);
}
