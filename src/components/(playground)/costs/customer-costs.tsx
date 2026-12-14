"use client";

/**
 * SHIELD: Costs → Customers — cost and margin per end customer, for teams
 * whose product is built on AI and sold to customers.
 *
 * Each customer the builder's apps tagged their calls with (SDK setCustomer),
 * its priced model usage in the window, the change on the window before,
 * calls, tokens, revenue, gross margin and AI cost as a share of revenue,
 * flagged past the organisation's threshold; untagged calls are a bucket of
 * their own so the customers add up to the apps. Every cost is an estimate
 * (tokens × the model's price), from the same rows as Costs → Apps and the
 * total AI cost (lib/platform/end-customers/costs.ts).
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { Download, Search } from "lucide-react";
import IntermediateState from "@/components/(playground)/intermediate-state";
import { Panel, ValueTile } from "@/components/(playground)/compliance/parts";
import { Sparkline } from "@/components/(playground)/costs/app-costs";
import CustomerRevenue from "@/components/(playground)/costs/customer-revenue";
import { Input } from "@/components/ui/input";
import getMessage from "@/constants/messages";
import { DOCS_BASE_URL } from "@/constants/documentation-links";
import { getFilterParamsForDashboard } from "@/helpers/client/filter";
import { customersCsv, type CustomerCostReport, type CustomerCostRow, type CustomerDetail } from "@/lib/platform/end-customers/shared";
import { getPingStatus } from "@/selectors/database-config";
import { getFilterDetails } from "@/selectors/filter";
import { useRootStore } from "@/store";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

const TH = "px-3 py-2 text-left font-medium";
const TH_NUM = "px-3 py-2 text-right font-medium";
const TD = "px-3 py-1.5";
const TD_NUM = "px-3 py-1.5 text-right tabular-nums";

export function money(value: number): string {
	const abs = Math.abs(value);
	const digits = abs >= 100 ? 0 : abs >= 1 ? 2 : abs > 0 && abs < 0.01 ? 4 : 2;
	return value.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: digits, maximumFractionDigits: digits });
}

const count = (value: number) => Math.round(value).toLocaleString("en-US");
const percent = (value: number | null) => (value === null ? "—" : `${Math.round(value * 1000) / 10}%`);

function changeOf(value: number | null): { text: string; tone: string } {
	const m = getMessage();
	if (value === null) return { text: m.APP_COSTS_CHANGE_NEW, tone: "text-stone-500 dark:text-stone-400" };
	const pct = Math.round(value * 100);
	if (pct === 0) return { text: "0%", tone: "text-stone-500 dark:text-stone-400" };
	return { text: `${pct > 0 ? "+" : ""}${pct}%`, tone: pct > 0 ? "text-amber-700 dark:text-amber-300" : "text-emerald-700 dark:text-emerald-300" };
}

function customerLabel(row: Pick<CustomerCostRow, "customer" | "name">): string {
	const m = getMessage();
	if (!row.customer) return m.END_CUSTOMERS_UNTAGGED;
	return row.name || row.customer;
}

function download(name: string, text: string) {
	const blob = new Blob([text], { type: "text/csv;charset=utf-8" });
	const url = URL.createObjectURL(blob);
	const a = document.createElement("a");
	a.href = url;
	a.download = name;
	a.click();
	URL.revokeObjectURL(url);
}

/** One customer's cost by app and model. */
function CustomerDrillDown({ row, onClose }: { row: CustomerCostRow; onClose: () => void }) {
	const m = getMessage();
	const filter = useRootStore(getFilterDetails);
	const { data, error, fireRequest, isLoading } = useFetchWrapper<CustomerDetail>();
	useEffect(() => {
		fireRequest({
			body: JSON.stringify({ ...getFilterParamsForDashboard(filter), customer: row.customer }),
			requestType: "POST",
			url: "/api/costs/customers/detail",
			responseDataKey: "data",
		});
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [row.customer, filter.timeLimit.start, filter.timeLimit.end]);

	return (
		<Panel
			title={m.END_CUSTOMERS_DETAIL_TITLE(customerLabel(row))}
			actions={
				<button type="button" onClick={onClose} className="text-xs text-stone-600 hover:underline dark:text-stone-300">
					{m.END_CUSTOMERS_DETAIL_CLOSE}
				</button>
			}
		>
			{row.name && row.customer ? <p className="mb-2 font-mono text-xs text-stone-500 dark:text-stone-400">{row.customer}</p> : null}
			{error && !data ? (
				<p className="text-sm text-red-700 dark:text-red-300">{m.END_CUSTOMERS_LOAD_FAILED}</p>
			) : !data || isLoading ? (
				<IntermediateState type="loading" />
			) : !data.byApp?.length ? (
				<p className="text-sm text-stone-500 dark:text-stone-400">{m.END_CUSTOMERS_DETAIL_EMPTY}</p>
			) : (
				<div className="overflow-x-auto">
					<table className="w-full text-xs">
						<thead className="border-b border-stone-200 text-stone-500 dark:border-stone-800 dark:text-stone-400">
							<tr>
								<th className={TH}>{m.APP_COSTS_COL_APP}</th>
								<th className={TH}>{m.END_CUSTOMERS_COL_MODEL}</th>
								<th className={TH_NUM}>{m.APP_COSTS_COL_COST}</th>
								<th className={TH_NUM}>{m.APP_COSTS_COL_CALLS}</th>
								<th className={TH_NUM}>{m.APP_COSTS_COL_TOKENS}</th>
							</tr>
						</thead>
						<tbody className="divide-y divide-stone-100 text-stone-800 dark:divide-stone-800 dark:text-stone-200">
							{data.byApp.flatMap((app) =>
								app.models.map((model, i) => (
									<tr key={`${app.app}|${model.provider}|${model.model}`}>
										<td className={`${TD} font-medium`}>{i === 0 ? app.app || m.APP_COSTS_UNNAMED : ""}</td>
										<td className={`${TD} font-mono`}>{model.model || "—"}</td>
										<td className={TD_NUM}>{money(model.amount)}</td>
										<td className={TD_NUM}>{count(model.calls)}</td>
										<td className={TD_NUM}>{count(model.tokens)}</td>
									</tr>
								))
							)}
						</tbody>
					</table>
				</div>
			)}
		</Panel>
	);
}

export default function CustomerCosts() {
	const m = getMessage();
	const filter = useRootStore(getFilterDetails);
	const pingStatus = useRootStore(getPingStatus);
	const { data, error, fireRequest, isFetched, isLoading } = useFetchWrapper<CustomerCostReport>();
	const [query, setQuery] = useState("");
	const [selected, setSelected] = useState<CustomerCostRow | null>(null);

	const load = useCallback(() => {
		fireRequest({
			body: JSON.stringify(getFilterParamsForDashboard(filter)),
			requestType: "POST",
			url: "/api/costs/customers",
			responseDataKey: "data",
		});
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [filter.timeLimit.start, filter.timeLimit.end]);

	useEffect(() => {
		if (pingStatus !== "pending") load();
	}, [pingStatus, load]);

	const rows = useMemo(() => {
		const all = data?.customers ?? [];
		const q = query.trim().toLowerCase();
		if (!q) return all;
		return all.filter((row) => row.customer.toLowerCase().includes(q) || (row.name ?? "").toLowerCase().includes(q));
	}, [data, query]);

	if (error && !data) {
		return (
			<div className="flex flex-col items-start gap-2 rounded-md border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-900/70 dark:bg-red-950/40 dark:text-red-300">
				<p>{m.END_CUSTOMERS_LOAD_FAILED}</p>
				<button type="button" onClick={load} className="rounded-md border border-red-300 px-2.5 py-1 text-xs font-medium hover:bg-red-100 dark:border-red-800 dark:hover:bg-red-900/40">
					{m.APP_COSTS_RETRY}
				</button>
			</div>
		);
	}
	if (!data) return <IntermediateState type={isLoading || !isFetched ? "loading" : "nodata"} />;

	const { totals } = data;
	const nothing = !data.customers.length && !data.untagged;

	return (
		<div className="flex flex-col gap-4">
			<div className="flex flex-wrap items-center gap-3">
				<p className="max-w-4xl text-sm text-stone-600 dark:text-stone-300">{m.END_CUSTOMERS_INTRO}</p>
				{isLoading ? <IntermediateState type="loading" classNames="w-auto p-0" /> : null}
			</div>

			{nothing ? (
				<div className="rounded-md border border-dashed border-stone-300 p-6 text-center text-sm text-stone-500 dark:border-stone-700 dark:text-stone-400">
					<p>{m.END_CUSTOMERS_EMPTY}</p>
					<a href={`${DOCS_BASE_URL}/latest/shield360/costs/customers`} target="_blank" rel="noreferrer" className="mt-2 inline-block text-emerald-700 hover:underline dark:text-emerald-300">
						{m.END_CUSTOMERS_EMPTY_LINK}
					</a>
				</div>
			) : (
				<>
					<div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
						<ValueTile href="#customers-table" label={m.END_CUSTOMERS_TILE_TAGGED} value={money(totals.tagged)} hint={m.END_CUSTOMERS_TILE_TAGGED_HINT(totals.customers)} />
						<ValueTile href="#customers-table" label={m.END_CUSTOMERS_TILE_UNTAGGED} value={money(totals.untagged)} hint={m.END_CUSTOMERS_TILE_UNTAGGED_HINT} />
						<ValueTile href="#customers-table"
							label={m.END_CUSTOMERS_TILE_REVENUE}
							value={money(totals.revenue)}
							hint={totals.revenue > 0 ? m.END_CUSTOMERS_TILE_REVENUE_HINT(percent((totals.revenue - totals.tagged) / totals.revenue)) : m.END_CUSTOMERS_TILE_NO_REVENUE}
						/>
						<ValueTile href="#customers-table"
							label={m.END_CUSTOMERS_TILE_FLAGGED}
							value={count(totals.flagged)}
							tone={totals.flagged ? "text-amber-700 dark:text-amber-300" : undefined}
							hint={m.END_CUSTOMERS_TILE_FLAGGED_HINT(percent(data.threshold))}
						/>
					</div>

					{!data.checks.customersMatchApps ? (
						<p role="status" className="rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-900/70 dark:bg-amber-950/40 dark:text-amber-200">
							{m.END_CUSTOMERS_RECONCILE_FAILED(data.checks.differences.map((d) => d.app || m.APP_COSTS_UNNAMED).join(", "))}
						</p>
					) : null}

					<Panel
						id="customers-table"
						title={m.END_CUSTOMERS_TABLE_TITLE}
						actions={
							<div className="flex items-center gap-2">
								<div className="relative">
									<Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-stone-400" />
									<Input
										aria-label={m.END_CUSTOMERS_SEARCH}
										placeholder={m.END_CUSTOMERS_SEARCH}
										value={query}
										onChange={(e) => setQuery(e.target.value)}
										className="h-7 w-48 pl-7 text-xs"
									/>
								</div>
								<button
									type="button"
									onClick={() => download(`customer-costs-${data.window.start.slice(0, 10)}-${data.window.end.slice(0, 10)}.csv`, customersCsv(data, m.END_CUSTOMERS_UNTAGGED))}
									className="inline-flex items-center gap-1 rounded-md border border-stone-200 px-2 py-1 text-xs font-medium text-stone-700 hover:bg-stone-50 dark:border-stone-700 dark:text-stone-200 dark:hover:bg-stone-800"
								>
									<Download className="h-3.5 w-3.5" />
									{m.END_CUSTOMERS_EXPORT_CSV}
								</button>
							</div>
						}
					>
						<div className="overflow-x-auto">
							<table className="w-full text-xs">
								<thead className="border-b border-stone-200 text-stone-500 dark:border-stone-800 dark:text-stone-400">
									<tr>
										<th className={TH}>{m.END_CUSTOMERS_COL_CUSTOMER}</th>
										<th className={TH_NUM}>{m.END_CUSTOMERS_COL_COST}</th>
										<th className={TH_NUM}>{m.APP_COSTS_COL_CHANGE}</th>
										<th className={TH_NUM}>{m.APP_COSTS_COL_CALLS}</th>
										<th className={TH_NUM}>{m.APP_COSTS_COL_TOKENS}</th>
										<th className={TH_NUM}>{m.END_CUSTOMERS_COL_REVENUE}</th>
										<th className={TH_NUM}>{m.END_CUSTOMERS_COL_MARGIN}</th>
										<th className={TH_NUM}>{m.END_CUSTOMERS_COL_SHARE}</th>
										<th className={TH}>{m.APP_COSTS_COL_TREND}</th>
										<th className={TH}>
											<span className="sr-only">{m.END_CUSTOMERS_COL_DETAIL}</span>
										</th>
									</tr>
								</thead>
								<tbody className="divide-y divide-stone-100 text-stone-800 dark:divide-stone-800 dark:text-stone-200">
									{[...rows, ...(data.untagged && !query ? [data.untagged] : [])].map((row) => {
										const label = customerLabel(row);
										const delta = changeOf(row.change);
										return (
											<tr key={row.customer || "__untagged"} className={row.customer ? "" : "text-stone-500 dark:text-stone-400"}>
												<td className={`${TD} max-w-[16rem] truncate font-medium`} title={row.customer || label}>
													{label}
												</td>
												<td className={TD_NUM} title={row.inBill > 0 ? m.APP_COSTS_ROW_SPLIT(money(row.counted), money(row.inBill)) : undefined}>
													{money(row.amount)}
												</td>
												<td className={`${TD_NUM} ${delta.tone}`} title={m.APP_COSTS_PREVIOUS(money(row.previous))}>
													{delta.text}
												</td>
												<td className={TD_NUM}>{count(row.calls)}</td>
												<td className={TD_NUM}>{count(row.tokens)}</td>
												<td className={TD_NUM} title={row.revenueSources.length ? m.END_CUSTOMERS_REVENUE_FROM(row.revenueSources.join(", ")) : undefined}>
													{row.revenue === null ? "—" : row.revenueCurrency ? `${row.revenue.toLocaleString("en-US")} ${row.revenueCurrency}` : money(row.revenue)}
												</td>
												<td className={TD_NUM}>{percent(row.margin)}</td>
												<td className={`${TD_NUM} ${row.flagged ? "font-semibold text-amber-700 dark:text-amber-300" : ""}`}>
													{percent(row.costShare)}
													{row.flagged ? <span className="sr-only"> {m.END_CUSTOMERS_FLAGGED}</span> : null}
												</td>
												<td className={TD}>
													<Sparkline values={row.daily} label={m.APP_COSTS_SPARK_LABEL(label)} />
												</td>
												<td className={TD}>
													<button type="button" onClick={() => setSelected(row)} className="whitespace-nowrap text-emerald-700 hover:underline dark:text-emerald-300">
														{m.END_CUSTOMERS_VIEW_DETAIL}
													</button>
												</td>
											</tr>
										);
									})}
									{!rows.length && query ? (
										<tr>
											<td colSpan={10} className="px-3 py-4 text-center text-stone-500 dark:text-stone-400">
												{m.END_CUSTOMERS_NO_MATCH}
											</td>
										</tr>
									) : null}
								</tbody>
							</table>
						</div>
						{data.omitted ? <p className="mt-2 text-xs text-stone-500 dark:text-stone-400">{m.END_CUSTOMERS_OMITTED(data.omitted)}</p> : null}
					</Panel>

					{selected ? <CustomerDrillDown row={selected} onClose={() => setSelected(null)} /> : null}
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.END_CUSTOMERS_BASIS_NOTE(data.hashTenantIds)}</p>
				</>
			)}

			<CustomerRevenue onChanged={load} />
		</div>
	);
}
