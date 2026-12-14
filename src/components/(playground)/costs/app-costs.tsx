"use client";

/**
 * SHIELD: Costs → Apps — cost per app for teams building on AI.
 *
 * Each instrumented app's (service's) priced model usage in the window, the
 * change on the window before, calls, tokens, cost per call, the model it
 * spent most on, a daily sparkline and a link to its traces. Every figure is
 * an estimate (tokens × the model's price, from the app's traces), and the
 * page says which part the Total AI cost counts and which part is inside a
 * connected vendor bill instead — the same rows and the same rule the total
 * uses (lib/platform/spend/app-cost.ts).
 */

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { AppCallsSheet } from "@/components/(playground)/workspaces/drawers/finance-records";
import { DetailTrigger } from "@/components/(playground)/workspaces/detail-sheet";
import IntermediateState from "@/components/(playground)/intermediate-state";
import { Panel, ValueTile } from "@/components/(playground)/compliance/parts";
import getMessage from "@/constants/messages";
import { getFilterParamsForDashboard } from "@/helpers/client/filter";
import { appTracesHref, type AppCostReport } from "@/lib/platform/spend/app-cost-shared";
import { getPingStatus } from "@/selectors/database-config";
import { getFilterDetails } from "@/selectors/filter";
import { useRootStore } from "@/store";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";
import { useWorkspaceHref } from "@/components/(playground)/workspaces/use-workspace-href";
// SHIELD: cost behind everything — each app's figure as every cost figure shows; the same figure Engineering's Services list shows for the app's model usage.
import CostChip from "@/components/(playground)/cost/cost-chip";
import { usageCostOf } from "@/lib/platform/cost/entity-cost-shared";

const TH = "px-3 py-2 text-left font-medium";
const TH_NUM = "px-3 py-2 text-right font-medium";
const TD = "px-3 py-1.5";
const TD_NUM = "px-3 py-1.5 text-right tabular-nums";

function money(value: number): string {
	const abs = Math.abs(value);
	const digits = abs >= 100 ? 0 : abs >= 1 ? 2 : abs > 0 && abs < 0.01 ? 4 : 2;
	return value.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: digits, maximumFractionDigits: digits });
}

function count(value: number): string {
	return Math.round(value).toLocaleString("en-US");
}

function change(value: number | null): { text: string; tone: string } {
	const m = getMessage();
	if (value === null) return { text: m.APP_COSTS_CHANGE_NEW, tone: "text-stone-500 dark:text-stone-400" };
	const pct = Math.round(value * 100);
	if (pct === 0) return { text: "0%", tone: "text-stone-500 dark:text-stone-400" };
	return {
		text: `${pct > 0 ? "+" : ""}${pct}%`,
		// More spend is the thing to look at: amber up, emerald down.
		tone: pct > 0 ? "text-amber-700 dark:text-amber-300" : "text-emerald-700 dark:text-emerald-300",
	};
}

/** A small line of the app's daily cost; flat when it spent nothing. */
export function Sparkline({ values, label }: { values: number[]; label: string }) {
	const width = 96;
	const height = 24;
	if (values.length < 2) return <span className="text-xs text-stone-400 dark:text-stone-500">—</span>;
	const max = Math.max(...values, 0);
	const step = width / (values.length - 1);
	const points = values.map((v, i) => `${(i * step).toFixed(1)},${(max > 0 ? height - 2 - (v / max) * (height - 4) : height - 2).toFixed(1)}`).join(" ");
	return (
		<svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={label} className="text-emerald-600 dark:text-emerald-400">
			<polyline points={points} fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" />
		</svg>
	);
}

/**
 * Cost per app (Costs → Apps). With `app`, the one app's row and its totals,
 * for that app's own page (SHIELD: the app hub).
 */
export default function AppCosts({ app, focus }: { app?: string; focus?: string } = {}) {
	// SHIELD: workspace isolation — links to another workspace's pages go through the gate.
	const inWorkspace = useWorkspaceHref();
	const m = getMessage();
	const filter = useRootStore(getFilterDetails);
	const pingStatus = useRootStore(getPingStatus);
	const { data, error, fireRequest, isFetched, isLoading } = useFetchWrapper<AppCostReport>();
	// SHIELD: drill-down (F1) — an app's cost opens its priced calls; ?app= (from Finance home) opens one at once.
	const [callsFor, setCallsFor] = useState<string | null>(null);
	useEffect(() => {
		if (focus) setCallsFor(focus);
	}, [focus]);

	const load = useCallback(() => {
		fireRequest({
			body: JSON.stringify(getFilterParamsForDashboard(filter)),
			requestType: "POST",
			url: "/api/costs/applications",
			responseDataKey: "data",
		});
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [filter.timeLimit.start, filter.timeLimit.end]);

	useEffect(() => {
		if (pingStatus !== "pending") load();
	}, [pingStatus, load]);

	if (error && !data) {
		return (
			<div className="flex flex-col items-start gap-2 rounded-md border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-900/70 dark:bg-red-950/40 dark:text-red-300">
				<p>{m.APP_COSTS_LOAD_FAILED}</p>
				<button
					type="button"
					onClick={load}
					className="rounded-md border border-red-300 px-2.5 py-1 text-xs font-medium hover:bg-red-100 dark:border-red-800 dark:hover:bg-red-900/40"
				>
					{m.APP_COSTS_RETRY}
				</button>
			</div>
		);
	}
	if (!data) return <IntermediateState type={isLoading || !isFetched ? "loading" : "nodata"} />;

	const apps = app === undefined ? data.apps ?? [] : (data.apps ?? []).filter((row) => row.app === app);
	const totals =
		app === undefined
			? data.totals
			: apps.reduce(
					(sum, row) => ({ amount: sum.amount + row.amount, counted: sum.counted + row.counted, inBill: sum.inBill + row.inBill, calls: sum.calls + row.calls, tokens: sum.tokens + row.tokens }),
					{ amount: 0, counted: 0, inBill: 0, calls: 0, tokens: 0 }
				);

	return (
		<div className="flex flex-col gap-4">
			<div className="flex flex-wrap items-center gap-3">
				<p className="max-w-4xl text-sm text-stone-600 dark:text-stone-300">{app === undefined ? m.APP_COSTS_INTRO : m.APP_COSTS_INTRO_ONE}</p>
				{isLoading ? <IntermediateState type="loading" classNames="w-auto p-0" /> : null}
			</div>

			{!apps.length ? (
				<div className="rounded-md border border-dashed border-stone-300 p-6 text-center text-sm text-stone-500 dark:border-stone-700 dark:text-stone-400">
					<p>{app === undefined ? m.APP_COSTS_EMPTY : m.APP_COSTS_EMPTY_ONE}</p>
					{/* SHIELD: workspace isolation — the span explorer is Engineering's page. */}
				</div>
			) : (
				<>
					<div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
						<ValueTile href="#app-costs-table" label={m.APP_COSTS_TILE_TOTAL} value={money(totals.amount)} hint={m.APP_COSTS_TILE_TOTAL_HINT(apps.length)} />
						<ValueTile href="#app-costs-table" label={m.APP_COSTS_TILE_COUNTED} value={money(totals.counted)} hint={m.APP_COSTS_TILE_COUNTED_HINT} />
						<ValueTile href="#app-costs-table"
							label={m.APP_COSTS_TILE_IN_BILL}
							value={money(totals.inBill)}
							hint={data.billedVendors.length ? m.APP_COSTS_TILE_IN_BILL_HINT(data.billedVendors.join(", ")) : m.APP_COSTS_TILE_NO_BILLS}
						/>
						<ValueTile href="#app-costs-table" label={m.APP_COSTS_TILE_CALLS} value={count(totals.calls)} hint={m.APP_COSTS_TILE_CALLS_HINT(count(totals.tokens))} />
					</div>

					<Panel id="app-costs-table" title={m.APP_COSTS_TABLE_TITLE}>
						<div className="overflow-x-auto">
							<table className="w-full text-xs">
								<thead className="border-b border-stone-200 text-stone-500 dark:border-stone-800 dark:text-stone-400">
									<tr>
										<th className={TH}>{m.APP_COSTS_COL_APP}</th>
										<th className={TH_NUM}>{m.APP_COSTS_COL_COST}</th>
										<th className={TH_NUM}>{m.APP_COSTS_COL_CHANGE}</th>
										<th className={TH_NUM}>{m.APP_COSTS_COL_CALLS}</th>
										<th className={TH_NUM}>{m.APP_COSTS_COL_TOKENS}</th>
										<th className={TH_NUM}>{m.APP_COSTS_COL_PER_CALL}</th>
										<th className={TH}>{m.APP_COSTS_COL_TOP_MODEL}</th>
										<th className={TH}>{m.APP_COSTS_COL_TREND}</th>
										<th className={TH}>
											<span className="sr-only">{m.APP_COSTS_COL_TRACES}</span>
										</th>
									</tr>
								</thead>
								<tbody className="divide-y divide-stone-100 text-stone-800 dark:divide-stone-800 dark:text-stone-200">
									{apps.map((row) => {
										const name = row.app || m.APP_COSTS_UNNAMED;
										const delta = change(row.change);
										return (
											<tr key={row.app || "__unnamed"}>
												<td className={`${TD} max-w-[16rem] truncate font-medium`} title={name}>
													{name}
												</td>
												<td className={TD_NUM} title={row.inBill > 0 ? m.APP_COSTS_ROW_SPLIT(money(row.counted), money(row.inBill)) : undefined}>
													{(() => {
														const cost = usageCostOf(row.amount, row.calls);
														return cost ? <CostChip cost={cost} window={data.window} /> : money(row.amount);
													})()}
													{row.app ? (
														<DetailTrigger onOpen={() => setCallsFor(row.app)} className="ml-2 text-xs" title={m.APP_CALLS_OPEN(name)}>
															{m.APP_CALLS_OPEN_SHORT}
														</DetailTrigger>
													) : null}
												</td>
												<td className={`${TD_NUM} ${delta.tone}`} title={m.APP_COSTS_PREVIOUS(money(row.previous))}>
													{delta.text}
												</td>
												<td className={TD_NUM}>{count(row.calls)}</td>
												<td className={TD_NUM}>{count(row.tokens)}</td>
												<td className={TD_NUM}>{row.costPerCall === null ? "—" : money(row.costPerCall)}</td>
												<td className={`${TD} max-w-48 truncate font-mono`} title={row.topModel ?? undefined}>
													{row.topModel ?? "—"}
												</td>
												<td className={TD}>
													<Sparkline values={row.daily} label={m.APP_COSTS_SPARK_LABEL(name)} />
												</td>
												<td className={TD}>
													{row.app && inWorkspace(appTracesHref(row.app)) ? (
														<Link href={inWorkspace(appTracesHref(row.app))!} className="whitespace-nowrap text-emerald-700 hover:underline dark:text-emerald-300">
															{m.APP_COSTS_VIEW_TRACES}
														</Link>
													) : null}
												</td>
											</tr>
										);
									})}
								</tbody>
							</table>
						</div>
					</Panel>
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.APP_COSTS_BASIS_NOTE}</p>
					{callsFor ? <AppCallsSheet app={callsFor} window={data.window} open={!!callsFor} onOpenChange={(o) => !o && setCallsFor(null)} /> : null}
				</>
			)}
		</div>
	);
}
