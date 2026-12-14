"use client";

/**
 * SHIELD: Costs → Compute — what each Kubernetes app costs to run.
 *
 * Each cluster's capacity, what its pods were charged and its Idle line; each
 * app's cost (pods grouped by the service their traces report, else their
 * workload); and the workloads that make pods bigger than they need to be:
 * over-requested, under-requested, or with memory peaks far above their
 * typical use. Every figure is an estimate of a share and says whether the
 * cluster's rate came from the cloud bill or from list prices
 * (lib/platform/compute-cost).
 */

import { Fragment, useCallback, useEffect, useState } from "react";
import IntermediateState from "@/components/(playground)/intermediate-state";
import { Panel, ValueTile } from "@/components/(playground)/compliance/parts";
import ComputeRateEditor from "@/components/(playground)/costs/compute-rate-editor";
import ComputePeak from "@/components/(playground)/costs/compute-peak";
import getMessage from "@/constants/messages";
import { getFilterParamsForDashboard } from "@/helpers/client/filter";
import { SERVERS_KEY, UNNAMED_CLUSTER, type AppSource, type ComputeBasis, type ComputeCostReport, type RateOverride, type SizingFlag } from "@/lib/platform/compute-cost/shared";
import { getRequestHeaders } from "@/utils/api";
import { getPingStatus } from "@/selectors/database-config";
import { getFilterDetails } from "@/selectors/filter";
import { useRootStore } from "@/store";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

const DOCS_URL = "https://docs.shield360.ai/latest/sdk/features/system-logs";

const TH = "px-3 py-2 text-left font-medium";
const TH_NUM = "px-3 py-2 text-right font-medium";
const TD = "px-3 py-1.5";
const TD_NUM = "px-3 py-1.5 text-right tabular-nums";

function money(value: number): string {
	const abs = Math.abs(value);
	const digits = abs >= 100 ? 0 : abs >= 1 ? 2 : abs > 0 && abs < 0.01 ? 4 : 2;
	return value.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: digits, maximumFractionDigits: digits });
}

function rate(value: number): string {
	return value.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 4, maximumFractionDigits: 4 });
}

/** Cores as Kubernetes writes them: 250m below one core, 1.5 above. */
export function cores(value: number | null): string {
	if (value === null) return "—";
	if (value < 1) return `${Math.max(1, Math.round(value * 1000))}m`;
	return `${Math.round(value * 100) / 100}`;
}

/** Bytes as Mi below a gibibyte, Gi above. */
export function bytes(value: number | null): string {
	if (value === null) return "—";
	const mib = value / 1024 ** 2;
	if (mib < 1024) return `${Math.max(1, Math.round(mib))}Mi`;
	return `${Math.round((mib / 1024) * 10) / 10}Gi`;
}

function pct(value: number | null): string {
	return value === null ? "—" : `${Math.round(value * 100)}%`;
}

function basisLabel(basis: ComputeBasis, billProject: string | null): { text: string; hint: string } {
	const m = getMessage();
	if (basis === "set") return { text: m.COMPUTE_COSTS_BASIS_SET, hint: m.COMPUTE_COSTS_BASIS_SET_HINT };
	if (basis === "billed" && billProject) return { text: m.COMPUTE_COSTS_BASIS_BILLED(billProject), hint: m.COMPUTE_COSTS_BASIS_BILLED_HINT };
	return { text: m.COMPUTE_COSTS_BASIS_LIST, hint: m.COMPUTE_COSTS_BASIS_LIST_HINT };
}

type RatesState = { rates: RateOverride[]; canManage: boolean };

function sourceHint(source: AppSource): string {
	const m = getMessage();
	return source === "traces" ? m.COMPUTE_COSTS_SOURCE_TRACES : source === "workload" ? m.COMPUTE_COSTS_SOURCE_WORKLOAD : m.COMPUTE_COSTS_SOURCE_POD;
}

function flagLabel(flag: SizingFlag): { text: string; hint: string; tone: string } {
	const m = getMessage();
	if (flag === "over")
		return {
			text: m.COMPUTE_COSTS_FLAG_OVER,
			hint: m.COMPUTE_COSTS_FLAG_OVER_HINT,
			tone: "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900/70 dark:bg-amber-950/40 dark:text-amber-300",
		};
	if (flag === "under")
		return {
			text: m.COMPUTE_COSTS_FLAG_UNDER,
			hint: m.COMPUTE_COSTS_FLAG_UNDER_HINT,
			tone: "border-red-200 bg-red-50 text-red-700 dark:border-red-900/70 dark:bg-red-950/40 dark:text-red-300",
		};
	return {
		text: m.COMPUTE_COSTS_FLAG_SPIKY,
		hint: m.COMPUTE_COSTS_FLAG_SPIKY_HINT,
		tone: "border-sky-200 bg-sky-50 text-sky-800 dark:border-sky-900/70 dark:bg-sky-950/40 dark:text-sky-300",
	};
}

// SHIELD: cost to run each app — `focus` (from Costs → Apps) narrows the apps table to those services.
export default function ComputeCosts({ focus = [], onClearFocus }: { focus?: string[]; onClearFocus?: () => void } = {}) {
	const m = getMessage();
	const filter = useRootStore(getFilterDetails);
	const pingStatus = useRootStore(getPingStatus);
	const { data, error, fireRequest, isFetched, isLoading } = useFetchWrapper<ComputeCostReport>();

	const load = useCallback(() => {
		fireRequest({
			body: JSON.stringify(getFilterParamsForDashboard(filter)),
			requestType: "POST",
			url: "/api/costs/compute",
			responseDataKey: "data",
		});
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [filter.timeLimit.start, filter.timeLimit.end]);

	useEffect(() => {
		if (pingStatus !== "pending") load();
	}, [pingStatus, load]);

	// SHIELD: cost to run each app — a narrowed visit opens at the apps table.
	const focusKey = focus.join(",");
	const loaded = !!data;
	useEffect(() => {
		if (focusKey && loaded) document.getElementById("compute-apps")?.scrollIntoView?.({ block: "start" });
	}, [focusKey, loaded]);

	const [rates, setRates] = useState<RatesState | null>(null);
	const [editing, setEditing] = useState<string | null>(null);
const [peakOf, setPeakOf] = useState<string | null>(null);
	const loadRates = useCallback(async () => {
		try {
			const response = await fetch("/api/costs/compute/rates", { cache: "no-store", headers: getRequestHeaders() });
			const body = (await response.json().catch(() => ({}))) as { data?: RatesState };
			setRates(response.ok && body.data ? body.data : { rates: [], canManage: false });
		} catch {
			setRates({ rates: [], canManage: false });
		}
	}, []);
	useEffect(() => {
		if (pingStatus !== "pending") void loadRates();
	}, [pingStatus, loadRates]);
	const rateFor = (cluster: string) => rates?.rates.find((r) => r.cluster === cluster) ?? null;
	const editButton = (cluster: string) =>
		rates?.canManage ? (
			<button type="button" onClick={() => setEditing(editing === cluster ? null : cluster)} className="whitespace-nowrap text-emerald-700 hover:underline dark:text-emerald-300">
				{m.COMPUTE_COSTS_RATES_EDIT}
			</button>
		) : null;
	const editorFor = (cluster: string, label: string) =>
		editing === cluster ? (
			<ComputeRateEditor
				key={cluster}
				cluster={cluster}
				label={label}
				current={rateFor(cluster)}
				onDone={(changed) => {
					setEditing(null);
					if (changed) {
						void loadRates();
						load();
					}
				}}
			/>
		) : null;

	if (error && !data) {
		return (
			<div className="flex flex-col items-start gap-2 rounded-md border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-900/70 dark:bg-red-950/40 dark:text-red-300">
				<p>{m.COMPUTE_COSTS_LOAD_FAILED}</p>
				<button
					type="button"
					onClick={load}
					className="rounded-md border border-red-300 px-2.5 py-1 text-xs font-medium hover:bg-red-100 dark:border-red-800 dark:hover:bg-red-900/40"
				>
					{m.COMPUTE_COSTS_RETRY}
				</button>
			</div>
		);
	}
	if (!data) return <IntermediateState type={isLoading || !isFetched ? "loading" : "nodata"} />;

	const clusterName = (name: string) => (name === UNNAMED_CLUSTER ? m.COMPUTE_COSTS_UNNAMED_CLUSTER : name);
	const capacityMissing = data.clusters.some((c) => !c.capacityKnown);
	const requestsMissing = data.clusters.some((c) => c.pods > 0 && !c.requestsKnown);
	const focusSet = new Set(focus);
	const focusedApps = focus.length ? data.apps.filter((a) => focusSet.has(a.app)) : data.apps;

	return (
		<div className="flex flex-col gap-4">
			<div className="flex flex-wrap items-center gap-3">
				<p className="max-w-4xl text-sm text-stone-600 dark:text-stone-300">{m.COMPUTE_COSTS_INTRO}</p>
				{isLoading ? <IntermediateState type="loading" classNames="w-auto p-0" /> : null}
			</div>

			{data.empty ? (
				<div className="rounded-md border border-dashed border-stone-300 p-6 text-center text-sm text-stone-500 dark:border-stone-700 dark:text-stone-400">
					<p>{m.COMPUTE_COSTS_EMPTY}</p>
					<p className="mx-auto mt-1 max-w-2xl text-xs">{m.COMPUTE_COSTS_EMPTY_HINT}</p>
					<a href={DOCS_URL} target="_blank" rel="noreferrer" className="mt-2 inline-block text-emerald-700 hover:underline dark:text-emerald-300">
						{m.COMPUTE_COSTS_EMPTY_LINK}
					</a>
				</div>
			) : (
				<>
					<div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
						<ValueTile href="#compute-apps" label={m.COMPUTE_COSTS_TILE_COST} value={money(data.totals.cost)} hint={m.COMPUTE_COSTS_TILE_COST_HINT(data.apps.length.toLocaleString("en-US"))} />
						<ValueTile href="#compute-sizing" label={m.COMPUTE_COSTS_TILE_IDLE} value={capacityMissing && data.totals.idle === 0 ? "—" : money(data.totals.idle)} hint={m.COMPUTE_COSTS_TILE_IDLE_HINT} />
						<ValueTile href="#compute-clusters"
	label={m.COMPUTE_COSTS_TILE_MONTHLY}
	value={money(data.totals.monthly)}
	hint={data.totals.overhead > 0 ? m.COMPUTE_COSTS_TILE_OVERHEAD_HINT(money(data.totals.overhead)) : m.COMPUTE_COSTS_TILE_MONTHLY_HINT}
/>
						<ValueTile href="#compute-sizing" label={m.COMPUTE_COSTS_TILE_SAVING} value={money(data.totals.monthlySaving)} hint={m.COMPUTE_COSTS_TILE_SAVING_HINT} />
					</div>

					{capacityMissing || requestsMissing || data.truncated ? (
						<div className="flex flex-col gap-1 rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-900/70 dark:bg-amber-950/40 dark:text-amber-300">
							{requestsMissing ? <p>{m.COMPUTE_COSTS_REQUESTS_MISSING}</p> : null}
							{capacityMissing ? <p>{m.COMPUTE_COSTS_CAPACITY_MISSING}</p> : null}
							{data.truncated ? <p>{m.COMPUTE_COSTS_TRUNCATED}</p> : null}
						</div>
					) : null}

					<Panel id="compute-clusters" title={m.COMPUTE_COSTS_CLUSTERS_TITLE}>
						<div className="overflow-x-auto">
							<table className="w-full text-xs">
								<thead className="border-b border-stone-200 text-stone-500 dark:border-stone-800 dark:text-stone-400">
									<tr>
										<th className={TH}>{m.COMPUTE_COSTS_COL_CLUSTER}</th>
										<th className={TH}>{m.COMPUTE_COSTS_COL_BASIS}</th>
										<th className={TH_NUM}>{m.COMPUTE_COSTS_COL_CPU_RATE}</th>
										<th className={TH_NUM}>{m.COMPUTE_COSTS_COL_MEM_RATE}</th>
										<th className={TH_NUM}>{m.COMPUTE_COSTS_COL_CAPACITY}</th>
										<th className={TH_NUM}>{m.COMPUTE_COSTS_COL_ALLOCATED}</th>
										<th className={TH_NUM}>{m.COMPUTE_COSTS_COL_IDLE}</th>
										<th className={TH_NUM} title={m.COMPUTE_COSTS_OVERHEAD_HINT}>
											{m.COMPUTE_COSTS_COL_OVERHEAD}
										</th>
										<th className={TH_NUM}>{m.COMPUTE_COSTS_COL_NODES}</th>
										<th className={TH_NUM}>{m.COMPUTE_COSTS_COL_PODS}</th>
										<th className={TH}>
											<span className="sr-only">{m.COMPUTE_COSTS_RATES_EDIT}</span>
										</th>
									</tr>
								</thead>
								<tbody className="divide-y divide-stone-100 text-stone-800 dark:divide-stone-800 dark:text-stone-200">
									{data.clusters.map((c) => (
										<tr key={c.cluster}>
											<td className={`${TD} font-medium`}>{clusterName(c.cluster)}</td>
											<td className={TD} title={basisLabel(c.basis, c.billProject).hint}>
												{basisLabel(c.basis, c.billProject).text}
											</td>
											<td className={TD_NUM}>{rate(c.rates.cpuCoreHour)}</td>
											<td className={TD_NUM}>{rate(c.rates.memGiBHour)}</td>
											<td className={TD_NUM}>{c.capacity === null ? "—" : money(c.capacity)}</td>
											<td className={TD_NUM}>{money(c.allocated)}</td>
											<td className={TD_NUM}>{c.idle === null ? "—" : money(c.idle)}</td>
											<td className={TD_NUM}>{money(c.overhead)}</td>
											<td className={TD_NUM}>{c.nodes}</td>
											<td className={TD_NUM}>{c.pods}</td>
											<td className={TD}>{editButton(c.cluster)}</td>
										</tr>
									))}
								</tbody>
							</table>
						</div>
						{data.clusters.map((c) => editorFor(c.cluster, clusterName(c.cluster)))}
					</Panel>

					<Panel id="compute-apps" title={m.COMPUTE_COSTS_APPS_TITLE}>
						{focus.length ? (
							<div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-stone-600 dark:text-stone-300" data-testid="compute-focus">
								<span>{m.COMPUTE_COSTS_FOCUS(focusedApps.length)}</span>
								{onClearFocus ? (
									<button type="button" onClick={onClearFocus} className="text-emerald-700 hover:underline dark:text-emerald-300">
										{m.COMPUTE_COSTS_FOCUS_CLEAR}
									</button>
								) : null}
							</div>
						) : null}
						<div className="overflow-x-auto">
							<table className="w-full text-xs">
								<thead className="border-b border-stone-200 text-stone-500 dark:border-stone-800 dark:text-stone-400">
									<tr>
										<th className={TH}>{m.COMPUTE_COSTS_COL_APP}</th>
										<th className={TH}>{m.COMPUTE_COSTS_COL_NAMESPACES}</th>
										<th className={TH_NUM}>{m.COMPUTE_COSTS_COL_PODS}</th>
										<th className={TH_NUM}>{m.COMPUTE_COSTS_COL_COST}</th>
										<th className={TH_NUM}>{m.COMPUTE_COSTS_COL_CPU}</th>
										<th className={TH_NUM}>{m.COMPUTE_COSTS_COL_MEMORY}</th>
										<th className={TH_NUM} title={m.COMPUTE_COSTS_SERVICES_HINT}>
											{m.COMPUTE_COSTS_COL_SERVICES}
										</th>
										<th className={TH_NUM} title={m.COMPUTE_COSTS_SERVERS_HINT}>
											{m.COMPUTE_COSTS_COL_SERVERS}
										</th>
										<th className={TH_NUM}>{m.COMPUTE_COSTS_COL_MONTHLY}</th>
										<th className={TH_NUM} title={m.COMPUTE_COSTS_EFFICIENCY_HINT}>
											{m.COMPUTE_COSTS_COL_EFFICIENCY}
										</th>
									</tr>
								</thead>
								<tbody className="divide-y divide-stone-100 text-stone-800 dark:divide-stone-800 dark:text-stone-200">
									{focusedApps.map((a) => (
										<tr key={a.app}>
											<td className={`${TD} max-w-[16rem] truncate font-medium`} title={sourceHint(a.source)}>
												{a.app}
											</td>
											<td className={`${TD} max-w-48 truncate`} title={a.namespaces.join(", ")}>
												{a.namespaces.join(", ") || "—"}
											</td>
											<td className={TD_NUM}>{a.pods}</td>
											<td className={TD_NUM}>{money(a.cost)}</td>
											<td className={TD_NUM}>{money(a.cpuCost)}</td>
											<td className={TD_NUM}>{money(a.memoryCost)}</td>
											<td className={TD_NUM} title={a.services.map((x) => `${x.service}: ${money(x.amount)}`).join("\n") || undefined}>
												{money(a.servicesCost)}
											</td>
											<td className={TD_NUM}>{money(a.serversCost)}</td>
											<td className={TD_NUM}>{money(a.monthly)}</td>
											<td className={TD_NUM}>{pct(a.efficiency)}</td>
										</tr>
									))}
								</tbody>
							</table>
						</div>
					</Panel>

					<RequestSplit data={data} />

					<Panel id="compute-sizing" title={m.COMPUTE_COSTS_SIZING_TITLE}>
						<p className="mb-2 max-w-4xl text-xs text-stone-600 dark:text-stone-300">{m.COMPUTE_COSTS_SIZING_INTRO}</p>
						{!data.sizing.length ? (
							<p className="text-xs text-stone-500 dark:text-stone-400">{m.COMPUTE_COSTS_SIZING_EMPTY}</p>
						) : (
							<div className="overflow-x-auto">
								<table className="w-full text-xs">
									<thead className="border-b border-stone-200 text-stone-500 dark:border-stone-800 dark:text-stone-400">
										<tr>
											<th className={TH}>{m.COMPUTE_COSTS_COL_WORKLOAD}</th>
											<th className={TH}>{m.COMPUTE_COSTS_COL_FINDINGS}</th>
											<th className={TH_NUM}>{m.COMPUTE_COSTS_COL_PODS}</th>
											<th className={TH_NUM}>{m.COMPUTE_COSTS_COL_CPU_REQUEST}</th>
											<th className={TH_NUM}>{m.COMPUTE_COSTS_COL_CPU_P95}</th>
											<th className={TH_NUM}>{m.COMPUTE_COSTS_COL_SUGGESTED}</th>
											<th className={TH_NUM}>{m.COMPUTE_COSTS_COL_MEM_REQUEST}</th>
											<th className={TH_NUM}>{m.COMPUTE_COSTS_COL_MEM_TYPICAL}</th>
											<th className={TH_NUM}>{m.COMPUTE_COSTS_COL_MEM_PEAK}</th>
											<th className={TH_NUM}>{m.COMPUTE_COSTS_COL_SUGGESTED}</th>
											<th className={TH_NUM}>{m.COMPUTE_COSTS_COL_SAVING}</th>
										</tr>
									</thead>
									<tbody className="divide-y divide-stone-100 text-stone-800 dark:divide-stone-800 dark:text-stone-200">
										{data.sizing.map((s) => (
											<Fragment key={s.key}>
											<tr>
												<td className={`${TD} max-w-[16rem]`}>
													<div className="truncate font-medium" title={s.workload}>
														{s.workload}
													</div>
													<div className="truncate text-stone-500 dark:text-stone-400" title={`${clusterName(s.cluster)} / ${s.namespace}`}>
														{s.namespace || clusterName(s.cluster)}
													</div>
												</td>
												<td className={TD}>
													<div className="flex flex-wrap gap-1">
														{s.flags.map((flag) => {
															const f = flagLabel(flag);
															return (
																<span key={flag} title={f.hint} className={`rounded-sm border px-1.5 py-0.5 text-[11px] font-medium ${f.tone}`}>
																	{f.text}
																</span>
															);
														})}
													</div>
													{s.flags.includes("spiky") && s.podNames.length ? (
														<button
															type="button"
															onClick={() => setPeakOf(peakOf === s.key ? null : s.key)}
															aria-expanded={peakOf === s.key}
															className="mt-1 whitespace-nowrap text-[11px] text-emerald-700 hover:underline dark:text-emerald-300"
														>
															{peakOf === s.key ? m.COMPUTE_COSTS_PEAK_CLOSE : m.COMPUTE_COSTS_PEAK_OPEN}
														</button>
													) : null}
												</td>
												<td className={TD_NUM}>{s.pods}</td>
												<td className={TD_NUM}>{s.cpuRequest === null ? m.COMPUTE_COSTS_NOT_SET : cores(s.cpuRequest)}</td>
												<td className={TD_NUM}>{cores(s.cpuP95)}</td>
												<td className={`${TD_NUM} font-medium`}>{cores(s.cpuSuggested)}</td>
												<td className={TD_NUM}>{s.memoryRequest === null ? m.COMPUTE_COSTS_NOT_SET : bytes(s.memoryRequest)}</td>
												<td className={TD_NUM}>{bytes(s.memoryTypical)}</td>
												<td className={TD_NUM}>{bytes(s.memoryPeak)}</td>
												<td className={`${TD_NUM} font-medium`}>{bytes(s.memorySuggested)}</td>
												<td className={TD_NUM}>{s.monthlySaving > 0 ? money(s.monthlySaving) : "—"}</td>
											</tr>
											{peakOf === s.key ? (
												<tr>
													<td colSpan={11} className="bg-stone-50 px-3 py-3 dark:bg-stone-900/40">
														<ComputePeak pods={s.podNames} />
													</td>
												</tr>
											) : null}
											</Fragment>
										))}
									</tbody>
								</table>
							</div>
						)}
					</Panel>

					<Panel title={m.COMPUTE_COSTS_SERVERS_TITLE}>
						<div className="mb-2 flex flex-wrap items-start justify-between gap-2">
							<p className="max-w-4xl text-xs text-stone-600 dark:text-stone-300">{m.COMPUTE_COSTS_SERVERS_INTRO}</p>
							<div className="flex items-center gap-2 text-xs text-stone-600 dark:text-stone-300">
								<span>
									{m.COMPUTE_COSTS_SERVERS_RATE}: {basisLabel(rateFor(SERVERS_KEY)?.cpuCoreHour ? "set" : "list", null).text}
								</span>
								{editButton(SERVERS_KEY)}
							</div>
						</div>
						{editorFor(SERVERS_KEY, m.COMPUTE_COSTS_SERVERS_KEY)}
						{data.servers.length ? (
							<div className="overflow-x-auto">
								<table className="w-full text-xs">
									<thead className="border-b border-stone-200 text-stone-500 dark:border-stone-800 dark:text-stone-400">
										<tr>
											<th className={TH}>{m.COMPUTE_COSTS_COL_SERVER}</th>
											<th className={TH}>{m.COMPUTE_COSTS_COL_BASIS}</th>
											<th className={TH}>{m.COMPUTE_COSTS_COL_SERVER_APPS}</th>
											<th className={TH_NUM}>{m.COMPUTE_COSTS_COL_SIZE}</th>
											<th className={TH_NUM}>{m.COMPUTE_COSTS_COL_COST}</th>
										</tr>
									</thead>
									<tbody className="divide-y divide-stone-100 text-stone-800 dark:divide-stone-800 dark:text-stone-200">
										{data.servers.map((srv) => (
											<tr key={`${srv.kind}:${srv.name}`}>
												<td className={`${TD} max-w-[16rem] truncate font-medium`} title={srv.name}>
													{srv.name}
												</td>
												<td className={TD}>
													{srv.kind === "bill" ? m.COMPUTE_COSTS_KIND_BILL : m.COMPUTE_COSTS_KIND_HOST} · {basisLabel(srv.basis, srv.kind === "bill" ? srv.name : null).text}
												</td>
												<td className={`${TD} max-w-[16rem] truncate`}>
													{srv.inBill ? m.COMPUTE_COSTS_SERVER_IN_BILL : srv.apps.length ? srv.apps.join(", ") : m.COMPUTE_COSTS_SERVER_NO_APP}
												</td>
												<td className={TD_NUM}>{srv.cores ? `${cores(srv.cores)} · ${bytes(srv.memoryBytes)}` : "—"}</td>
												<td className={TD_NUM}>{money(srv.cost)}</td>
											</tr>
										))}
									</tbody>
								</table>
							</div>
						) : null}
					</Panel>

					{data.unassigned.length ? (
						<Panel title={m.COMPUTE_COSTS_UNASSIGNED_TITLE}>
							<p className="mb-2 max-w-4xl text-xs text-stone-600 dark:text-stone-300">{m.COMPUTE_COSTS_UNASSIGNED_INTRO}</p>
							<div className="overflow-x-auto">
								<table className="w-full text-xs">
									<thead className="border-b border-stone-200 text-stone-500 dark:border-stone-800 dark:text-stone-400">
										<tr>
											<th className={TH}>{m.COMPUTE_COSTS_COL_PROJECT}</th>
											<th className={TH}>{m.COMPUTE_COSTS_COL_TOP_SERVICES}</th>
											<th className={TH_NUM}>{m.COMPUTE_COSTS_COL_COST}</th>
										</tr>
									</thead>
									<tbody className="divide-y divide-stone-100 text-stone-800 dark:divide-stone-800 dark:text-stone-200">
										{data.unassigned.map((u) => (
											<tr key={u.project}>
												<td className={`${TD} max-w-[16rem] truncate font-medium`} title={u.project}>
													{u.project}
												</td>
												<td className={`${TD} max-w-[24rem] truncate`}>{u.services.map((x) => x.service).join(", ")}</td>
												<td className={TD_NUM}>{money(u.amount)}</td>
											</tr>
										))}
									</tbody>
								</table>
							</div>
						</Panel>
					) : null}

					<p className="text-xs text-stone-500 dark:text-stone-400">
						{m.COMPUTE_COSTS_BASIS_NOTE} {m.COMPUTE_COSTS_WINDOW_NOTE(String(data.hours))}
					</p>
				</>
			)}
		</div>
	);
}

const CUSTOMERS_DOCS_URL = "https://docs.shield360.ai/latest/shield360/costs/customers";

/** Cost by route and the cost to serve each customer (Costs → Compute). */
export function RequestSplit({ data }: { data: ComputeCostReport }) {
	const m = getMessage();
	const split = data.requests;
	if (!split) return null;
	const share = (v: number) => `${Math.round(v * 1000) / 10}%`;
	return (
		<>
			<Panel title={m.COMPUTE_COSTS_ROUTES_TITLE}>
				<p className="mb-2 max-w-4xl text-xs text-stone-600 dark:text-stone-300">{m.COMPUTE_COSTS_ROUTES_INTRO}</p>
				{!split.routes.length ? (
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.COMPUTE_COSTS_ROUTES_EMPTY}</p>
				) : (
					<div className="overflow-x-auto">
						<table className="w-full text-xs">
							<thead className="border-b border-stone-200 text-stone-500 dark:border-stone-800 dark:text-stone-400">
								<tr>
									<th className={TH}>{m.COMPUTE_COSTS_COL_ROUTE}</th>
									<th className={TH}>{m.COMPUTE_COSTS_COL_APP}</th>
									<th className={TH_NUM}>{m.COMPUTE_COSTS_COL_REQUESTS}</th>
									<th className={TH_NUM}>{m.COMPUTE_COSTS_COL_SHARE}</th>
									<th className={TH_NUM}>{m.COMPUTE_COSTS_COL_COST}</th>
									<th className={TH_NUM}>{m.COMPUTE_COSTS_COL_MONTHLY}</th>
									<th className={TH_NUM}>{m.COMPUTE_COSTS_COL_PER_THOUSAND}</th>
								</tr>
							</thead>
							<tbody className="divide-y divide-stone-100 text-stone-800 dark:divide-stone-800 dark:text-stone-200">
								{split.routes.map((r) => (
									<tr key={`${r.app}\u0000${r.route}`}>
										<td className={`${TD} max-w-[20rem] truncate font-mono`} title={r.route}>
											{r.route}
										</td>
										<td className={`${TD} max-w-48 truncate`}>{r.app}</td>
										<td className={TD_NUM}>{r.requests.toLocaleString("en-US")}</td>
										<td className={TD_NUM}>{share(r.share)}</td>
										<td className={TD_NUM}>{money(r.cost)}</td>
										<td className={TD_NUM}>{money(r.monthly)}</td>
										<td className={TD_NUM}>{r.perThousand === null ? "—" : money(r.perThousand)}</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
				)}
				{split.unsplitApps.length ? <p className="mt-2 text-xs text-stone-500 dark:text-stone-400">{m.COMPUTE_COSTS_UNSPLIT(split.unsplitApps.join(", "))}</p> : null}
			</Panel>

			<Panel title={m.COMPUTE_COSTS_CUSTOMERS_TITLE}>
				<p className="mb-2 max-w-4xl text-xs text-stone-600 dark:text-stone-300">{m.COMPUTE_COSTS_CUSTOMERS_INTRO}</p>
				{!split.customers.length ? (
					<p className="text-xs text-stone-500 dark:text-stone-400">
						{m.COMPUTE_COSTS_CUSTOMERS_EMPTY}{" "}
						<a href={CUSTOMERS_DOCS_URL} target="_blank" rel="noreferrer" className="text-emerald-700 hover:underline dark:text-emerald-300">
							{m.COMPUTE_COSTS_CUSTOMERS_HOW}
						</a>
					</p>
				) : (
					<div className="overflow-x-auto">
						<table className="w-full text-xs">
							<thead className="border-b border-stone-200 text-stone-500 dark:border-stone-800 dark:text-stone-400">
								<tr>
									<th className={TH}>{m.COMPUTE_COSTS_COL_CUSTOMER}</th>
									<th className={TH}>{m.COMPUTE_COSTS_COL_TOP_APPS}</th>
									<th className={TH_NUM}>{m.COMPUTE_COSTS_COL_REQUESTS}</th>
									<th className={TH_NUM}>{m.COMPUTE_COSTS_COL_COST}</th>
									<th className={TH_NUM}>{m.COMPUTE_COSTS_COL_MONTHLY}</th>
								</tr>
							</thead>
							<tbody className="divide-y divide-stone-100 text-stone-800 dark:divide-stone-800 dark:text-stone-200">
								{[...split.customers, ...(split.untagged ? [split.untagged] : [])].map((c) => (
									<tr key={c.customer || "__untagged"}>
										<td className={`${TD} max-w-[16rem] truncate font-medium`} title={c.customer || undefined}>
											{c.customer ? c.name || c.customer : m.COMPUTE_COSTS_UNTAGGED}
										</td>
										<td className={`${TD} max-w-[20rem] truncate`}>{c.apps.map((a) => a.app).join(", ")}</td>
										<td className={TD_NUM}>{c.requests.toLocaleString("en-US")}</td>
										<td className={TD_NUM}>{money(c.cost)}</td>
										<td className={TD_NUM}>{money(c.monthly)}</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
				)}
			</Panel>
		</>
	);
}
