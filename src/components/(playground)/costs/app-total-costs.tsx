"use client";

/**
 * SHIELD: Costs → Apps — what each app costs to run.
 *
 * One row per app (its services grouped by namespace or shared name): the
 * Compute ledger's cost, the AI ledger's priced model calls and its part of
 * the cloud bill, tagged or allocated by compute share, with the total and a
 * monthly run-rate. The strip above reconciles the shared part to the cloud
 * bill. Every figure drills down: compute to Costs → Compute narrowed to the
 * app's services, AI spend to the priced calls, shared cloud to how it was
 * allocated (lib/platform/spend/app-total-cost-shared.ts).
 */

import Link from "next/link";
import { Fragment, useCallback, useEffect, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { AppCallsSheet } from "@/components/(playground)/workspaces/drawers/finance-records";
import IntermediateState from "@/components/(playground)/intermediate-state";
import { Panel, ValueTile } from "@/components/(playground)/compliance/parts";
import getMessage from "@/constants/messages";
import { getFilterParamsForDashboard } from "@/helpers/client/filter";
import { PLATFORM_KEY, UNNAMED_KEY, computeHref, type AppTotalReport, type AppTotalRow } from "@/lib/platform/spend/app-total-cost-shared";
import { getPingStatus } from "@/selectors/database-config";
import { getFilterDetails } from "@/selectors/filter";
import { useRootStore } from "@/store";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

const TH = "px-3 py-2 text-left font-medium";
const TH_NUM = "px-3 py-2 text-right font-medium";
const TD = "px-3 py-1.5";
const TD_NUM = "px-3 py-1.5 text-right tabular-nums";
const LINK = "text-emerald-700 hover:underline dark:text-emerald-300";
const CLOUD_HREF = "/costs?tab=cloud";
const CONFIG_HREF = "/costs?tab=configuration";
const COMPUTE_TAB_HREF = "/costs?tab=compute";

function money(value: number): string {
	const abs = Math.abs(value);
	const digits = abs >= 100 ? 0 : abs >= 1 ? 2 : abs > 0 && abs < 0.01 ? 4 : 2;
	return value.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: digits, maximumFractionDigits: digits });
}

/** Money to the cent, for the reconciliation line, where every figure must add up as printed. */
function exact(value: number): string {
	return value.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

const pct = (v: number) => `${(Math.round(v * 1000) / 10).toLocaleString("en-US")}%`;

function nameOf(row: AppTotalRow): string {
	const m = getMessage();
	return row.key === PLATFORM_KEY ? m.APP_TOTAL_PLATFORM : row.key === UNNAMED_KEY ? m.APP_TOTAL_UNNAMED : row.key;
}

function Notice({ children }: { children: React.ReactNode }) {
	return <div className="flex flex-col gap-1 rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-900/70 dark:bg-amber-950/40 dark:text-amber-300">{children}</div>;
}

/** How one app's shared cloud figure was reached. */
function SharedDetail({ row, data, onClose }: { row: AppTotalRow; data: AppTotalReport; onClose: () => void }) {
	const m = getMessage();
	return (
		<div className="flex flex-col gap-2 rounded-md border border-stone-200 bg-stone-50 p-3 text-xs text-stone-700 dark:border-stone-800 dark:bg-stone-950/40 dark:text-stone-300" data-testid="app-total-shared-detail">
			<div className="flex items-center justify-between gap-2">
				<p className="font-semibold text-stone-900 dark:text-stone-100">{m.APP_TOTAL_SHARED_TITLE(nameOf(row))}</p>
				<button type="button" onClick={onClose} className={LINK}>
					{m.APP_TOTAL_CLOSE}
				</button>
			</div>
			{row.taggedLines.length ? (
				<div>
					<p>{m.APP_TOTAL_SHARED_TAGGED(money(row.sharedTagged))}</p>
					<ul className="mt-1 list-disc pl-5">
						{row.taggedLines.map((l) => (
							<li key={`${l.project}:${l.service}`}>
								{l.project} · {l.service}: {money(l.amount)}
							</li>
						))}
					</ul>
				</div>
			) : (
				<p>{m.APP_TOTAL_SHARED_NONE_TAGGED}</p>
			)}
			<p>{row.computeShare === null || row.computeShare === 0 ? m.APP_TOTAL_SHARED_NO_SHARE : m.APP_TOTAL_SHARED_ALLOCATED(money(row.sharedAllocated), pct(row.computeShare), money(data.bill.pool))}</p>
			<p className="text-stone-500 dark:text-stone-400">{m.APP_TOTAL_SHARED_RULE}</p>
			<Link href={CLOUD_HREF} className={LINK}>
				{m.APP_TOTAL_OPEN_CLOUD}
			</Link>
		</div>
	);
}

export default function AppTotalCosts({ focus }: { focus?: string } = {}) {
	const m = getMessage();
	const filter = useRootStore(getFilterDetails);
	const pingStatus = useRootStore(getPingStatus);
	const { data, error, fireRequest, isFetched, isLoading } = useFetchWrapper<AppTotalReport>();
	const [open, setOpen] = useState<Set<string>>(new Set());
	const [sharedFor, setSharedFor] = useState<string | null>(null);
	// ?app= (Finance home, budgets) opens that service's priced calls at once.
	const [callsFor, setCallsFor] = useState<string | null>(null);
	useEffect(() => {
		if (focus) setCallsFor(focus);
	}, [focus]);

	const load = useCallback(() => {
		fireRequest({
			body: JSON.stringify(getFilterParamsForDashboard(filter)),
			requestType: "POST",
			url: "/api/costs/applications/total",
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
				<p>{m.APP_TOTAL_LOAD_FAILED}</p>
				<button type="button" onClick={load} className="rounded-md border border-red-300 px-2.5 py-1 text-xs font-medium hover:bg-red-100 dark:border-red-800 dark:hover:bg-red-900/40">
					{m.APP_TOTAL_RETRY}
				</button>
			</div>
		);
	}
	if (!data || !Array.isArray(data.apps)) return <IntermediateState type={isLoading || !isFetched ? "loading" : "nodata"} />;

	const toggle = (key: string) =>
		setOpen((prev) => {
			const next = new Set(prev);
			if (next.has(key)) next.delete(key);
			else next.add(key);
			return next;
		});
	const aiServices = (row: AppTotalRow) => row.services.filter((s) => s.ai > 0 || s.aiCalls > 0);
	const computeServices = (row: AppTotalRow) => row.services.filter((s) => s.compute > 0 || s.pods > 0).map((s) => s.service);
	const unavailable = [
		...(!data.compute.available ? [m.APP_TOTAL_PART_COMPUTE] : []),
		...(!data.ai.available ? [m.APP_TOTAL_PART_AI] : []),
		...(!data.bill.available ? [m.APP_TOTAL_PART_BILL] : []),
	];
	const u = data.bill.unallocated;
	const notices = [
		unavailable.length ? m.APP_TOTAL_NOTICE_UNAVAILABLE(unavailable.join(", ")) : null,
		data.bill.available && !data.bill.connected ? m.APP_TOTAL_NOTICE_NO_BILL : null,
		data.compute.available && data.compute.empty ? m.APP_TOTAL_NOTICE_NO_COMPUTE : null,
		data.compute.projected ? m.APP_TOTAL_NOTICE_PROJECTED(data.compute.hours.toLocaleString("en-US")) : null,
		data.ai.available && data.totals.aiCalls === 0 ? m.APP_TOTAL_NOTICE_NO_AI : null,
		data.bill.untagged && data.totals.sharedAllocated > 0 ? m.APP_TOTAL_NOTICE_UNTAGGED : null,
		data.compute.unnamedCluster ? m.APP_TOTAL_NOTICE_UNNAMED_CLUSTER : null,
		data.compute.requestsMissing ? m.COMPUTE_COSTS_REQUESTS_MISSING : null,
		data.compute.capacityMissing && !data.compute.empty ? m.COMPUTE_COSTS_CAPACITY_MISSING : null,
	].filter((n): n is string => !!n);
	const nothing = !data.apps.length && !data.bill.connected;

	return (
		<div className="flex flex-col gap-4" data-testid="app-total-costs">
			<div className="flex flex-wrap items-center gap-3">
				<p className="max-w-4xl text-sm text-stone-600 dark:text-stone-300">{m.APP_TOTAL_INTRO}</p>
				{isLoading ? <IntermediateState type="loading" classNames="w-auto p-0" /> : null}
			</div>

			{nothing ? (
				<div className="rounded-md border border-dashed border-stone-300 p-6 text-center text-sm text-stone-500 dark:border-stone-700 dark:text-stone-400" data-testid="app-total-empty">
					<p>{m.APP_TOTAL_EMPTY}</p>
					<p className="mx-auto mt-1 max-w-2xl text-xs">{m.APP_TOTAL_EMPTY_HINT}</p>
					<div className="mt-2 flex justify-center gap-4">
						<Link href={COMPUTE_TAB_HREF} className={LINK}>
							{m.APP_TOTAL_EMPTY_COMPUTE_LINK}
						</Link>
						<Link href={CONFIG_HREF} className={LINK}>
							{m.APP_TOTAL_EMPTY_BILL_LINK}
						</Link>
					</div>
					{unavailable.length ? <p className="mt-2 text-xs">{m.APP_TOTAL_NOTICE_UNAVAILABLE(unavailable.join(", "))}</p> : null}
				</div>
			) : (
				<>
					<div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
						<ValueTile href="#app-total-table" label={m.APP_TOTAL_TILE_TOTAL} value={money(data.totals.total)} hint={m.APP_TOTAL_TILE_TOTAL_HINT(data.apps.length, money(data.totals.monthly))} />
						<ValueTile href="#app-total-table" label={m.APP_TOTAL_TILE_COMPUTE} value={money(data.totals.compute)} hint={m.APP_TOTAL_TILE_COMPUTE_HINT} />
						<ValueTile href="#app-total-table" label={m.APP_TOTAL_TILE_AI} value={money(data.totals.ai)} hint={m.APP_TOTAL_TILE_AI_HINT(data.totals.aiCalls.toLocaleString("en-US"))} />
						<ValueTile
							href="#app-total-reconcile"
							label={m.APP_TOTAL_TILE_SHARED}
							value={money(data.totals.shared)}
							hint={data.bill.connected ? m.APP_TOTAL_TILE_SHARED_HINT(money(data.totals.sharedTagged), money(data.totals.sharedAllocated)) : m.APP_TOTAL_TILE_NO_BILL}
						/>
						<ValueTile
							href="#app-total-reconcile"
							label={m.APP_TOTAL_TILE_UNALLOCATED}
							value={data.bill.connected ? money(data.totals.unallocated) : "—"}
							hint={data.bill.connected ? m.APP_TOTAL_TILE_UNALLOCATED_HINT : m.APP_TOTAL_TILE_NO_BILL}
						/>
					</div>

					{data.bill.connected ? (
						<div id="app-total-reconcile" className="flex scroll-mt-4 flex-col gap-1 rounded-md border border-stone-200 bg-white p-3 text-xs text-stone-700 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-300" data-testid="app-total-reconcile">
							<p className="font-medium text-stone-900 dark:text-stone-100">
								{m.APP_TOTAL_RECONCILE(exact(data.bill.amount), exact(data.totals.compute), exact(data.totals.shared), exact(data.totals.unallocated))}
							</p>
							<p>{data.bill.rate ? m.APP_TOTAL_RECONCILE_RATE(data.bill.from, data.bill.to, data.bill.billedDays) : m.APP_TOTAL_RECONCILE_DAYS(data.bill.from, data.bill.to, data.bill.billedDays, money(data.bill.billedTotal))}</p>
							{data.bill.aiServices > 0 ? <p>{m.APP_TOTAL_RECONCILE_AI(money(data.bill.aiServices))}</p> : null}
							{u.taggedElsewhere > 0 ? (
								<p>
									{m.APP_TOTAL_UNALLOCATED_ELSEWHERE(money(u.taggedElsewhere))} {data.bill.taggedElsewhere.map((l) => `${l.project} · ${l.service}: ${money(l.amount)}`).join("; ")}
								</p>
							) : null}
							{u.noCompute > 0 ? <p>{m.APP_TOTAL_UNALLOCATED_NO_COMPUTE(money(u.noCompute))}</p> : null}
							{u.overEstimate > 0 ? <p>{m.APP_TOTAL_UNALLOCATED_OVER(money(u.overEstimate))}</p> : null}
							{Math.abs(u.drift) >= 0.01 ? <p>{m.APP_TOTAL_UNALLOCATED_DRIFT(money(u.drift))}</p> : null}
							<Link href={CLOUD_HREF} className={LINK}>
								{m.APP_TOTAL_OPEN_CLOUD}
							</Link>
						</div>
					) : null}

					{notices.length ? (
						<Notice>
							{notices.map((n) => (
								<p key={n}>{n}</p>
							))}
						</Notice>
					) : null}

					<Panel id="app-total-table" title={m.APP_TOTAL_TABLE_TITLE}>
						<div className="overflow-x-auto">
							<table className="w-full text-xs">
								<thead className="border-b border-stone-200 text-stone-500 dark:border-stone-800 dark:text-stone-400">
									<tr>
										<th className={TH}>{m.APP_TOTAL_COL_APP}</th>
										<th className={TH}>{m.APP_TOTAL_COL_SERVICES}</th>
										<th className={TH_NUM}>{m.APP_TOTAL_COL_COMPUTE}</th>
										<th className={TH_NUM}>{m.APP_TOTAL_COL_AI}</th>
										<th className={TH_NUM} title={m.APP_TOTAL_COL_SHARED_HINT}>
											{m.APP_TOTAL_COL_SHARED}
										</th>
										<th className={TH_NUM}>{m.APP_TOTAL_COL_TOTAL}</th>
										<th className={TH_NUM} title={m.APP_TOTAL_COL_MONTHLY_HINT}>
											{m.APP_TOTAL_COL_MONTHLY}
										</th>
									</tr>
								</thead>
								<tbody className="divide-y divide-stone-100 text-stone-800 dark:divide-stone-800 dark:text-stone-200">
									{data.apps.map((row) => {
										const name = nameOf(row);
										const expanded = open.has(row.key);
										const ai = aiServices(row);
										const services = computeServices(row);
										return (
											<Fragment key={row.key || "__unnamed"}>
												<tr data-testid="app-total-row">
													<td className={`${TD} max-w-[16rem] font-medium`} title={row.kind === "platform" ? m.APP_TOTAL_PLATFORM_HINT : row.namespaces.join(", ") || undefined}>
														<button
															type="button"
															onClick={() => toggle(row.key)}
															aria-expanded={expanded}
															aria-label={expanded ? m.APP_TOTAL_COLLAPSE(name) : m.APP_TOTAL_EXPAND(name)}
															className="inline-flex max-w-full items-center gap-1 truncate text-left hover:underline"
														>
															{expanded ? <ChevronDown className="h-3.5 w-3.5 shrink-0" /> : <ChevronRight className="h-3.5 w-3.5 shrink-0" />}
															<span className="truncate">{name}</span>
														</button>
													</td>
													<td className={`${TD} text-stone-500 dark:text-stone-400`}>{m.APP_TOTAL_SERVICE_COUNT(row.services.length)}</td>
													<td className={TD_NUM}>
														{services.length ? (
															<Link href={computeHref(services)} className={LINK} title={m.APP_TOTAL_OPEN_COMPUTE(name)}>
																{money(row.compute)}
															</Link>
														) : (
															money(row.compute)
														)}
													</td>
													<td className={TD_NUM}>
														{ai.length ? (
															<button
																type="button"
																className={LINK}
																title={m.APP_TOTAL_OPEN_AI(name)}
																onClick={() => (ai.length === 1 && ai[0].service ? setCallsFor(ai[0].service) : toggle(row.key))}
															>
																{money(row.ai)}
															</button>
														) : (
															money(row.ai)
														)}
													</td>
													<td className={TD_NUM}>
														{data.bill.connected ? (
															<button type="button" className={LINK} title={m.APP_TOTAL_OPEN_SHARED(name)} onClick={() => setSharedFor(sharedFor === row.key ? null : row.key)}>
																{money(row.shared)}
															</button>
														) : (
															money(row.shared)
														)}
														{row.sharedAllocated > 0 ? <span className="ml-1 text-[10px] uppercase text-stone-400 dark:text-stone-500">{m.APP_TOTAL_ALLOCATED_LABEL}</span> : null}
													</td>
													<td className={`${TD_NUM} font-semibold`}>{money(row.total)}</td>
													<td className={TD_NUM}>{money(row.monthly)}</td>
												</tr>
												{sharedFor === row.key ? (
													<tr>
														<td colSpan={7} className="px-3 py-2">
															<SharedDetail row={row} data={data} onClose={() => setSharedFor(null)} />
														</td>
													</tr>
												) : null}
												{expanded ? (
													<tr>
														<td colSpan={7} className="bg-stone-50 px-3 py-2 dark:bg-stone-950/40">
															<table className="w-full text-xs" data-testid="app-total-services">
																<thead className="text-stone-500 dark:text-stone-400">
																	<tr>
																		<th className={TH}>{m.APP_TOTAL_SVC_COL}</th>
																		<th className={TH}>{m.APP_TOTAL_SVC_NAMESPACES}</th>
																		<th className={TH_NUM}>{m.APP_TOTAL_SVC_PODS}</th>
																		<th className={TH_NUM}>{m.APP_TOTAL_COL_COMPUTE}</th>
																		<th className={TH_NUM}>{m.APP_TOTAL_COL_AI}</th>
																	</tr>
																</thead>
																<tbody>
																	{row.services.map((s) => (
																		<tr key={s.service || "__unnamed"}>
																			<td className={`${TD} max-w-[16rem] truncate font-mono`} title={s.service}>
																				{s.service || m.APP_TOTAL_UNNAMED}
																			</td>
																			<td className={`${TD} max-w-48 truncate`} title={s.namespaces.join(", ")}>
																				{s.namespaces.join(", ") || "—"}
																			</td>
																			<td className={TD_NUM}>{s.pods}</td>
																			<td className={TD_NUM}>
																				{s.compute > 0 || s.pods > 0 ? (
																					<Link href={computeHref([s.service])} className={LINK} title={m.APP_TOTAL_OPEN_COMPUTE(s.service)}>
																						{money(s.compute)}
																					</Link>
																				) : (
																					money(s.compute)
																				)}
																			</td>
																			<td className={TD_NUM}>
																				{s.ai > 0 && s.service ? (
																					<button type="button" className={LINK} title={m.APP_TOTAL_OPEN_AI(s.service)} onClick={() => setCallsFor(s.service)}>
																						{money(s.ai)}
																					</button>
																				) : (
																					money(s.ai)
																				)}
																			</td>
																		</tr>
																	))}
																</tbody>
															</table>
														</td>
													</tr>
												) : null}
											</Fragment>
										);
									})}
								</tbody>
							</table>
						</div>
					</Panel>
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.APP_TOTAL_BASIS_NOTE}</p>
				</>
			)}
			{callsFor ? <AppCallsSheet app={callsFor} window={data.window} open={!!callsFor} onOpenChange={(o) => !o && setCallsFor(null)} /> : null}
		</div>
	);
}
