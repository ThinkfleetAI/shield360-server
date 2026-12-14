"use client";

/**
 * Executive.
 *
 * What AI costs, whose it is, and what it produced, on one page, for the
 * person who signs the bill. Every figure is one that exists on another
 * screen; this page joins them by person and by department and says how
 * each was arrived at.
 */

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Briefcase, Loader2 } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import Filter from "@/components/(playground)/filter";
import IntermediateState from "@/components/(playground)/intermediate-state";
import EntityLink from "@/components/(playground)/collector/entity-link";
import { Panel, ValueTile } from "@/components/(playground)/compliance/parts";
// SHIELD: the AI analyst's weekly briefing, for the people this page is for.
import WeeklyBriefingCard from "@/components/(playground)/analyst/weekly-briefing-card";
import { CrossModulePanel } from "@/components/module-teaser";
import getMessage from "@/constants/messages";
import { getFilterParamsForDashboard } from "@/helpers/client/filter";
import type { ExecutivePerson, ExecutiveSummary } from "@/lib/platform/executive/summary";
import { getPingStatus } from "@/selectors/database-config";
import { getFilterDetails } from "@/selectors/filter";
import { useRootStore } from "@/store";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

const HEADER_TONE = "border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-900 dark:bg-sky-950 dark:text-sky-300";

function money(value: number | null, currency = "USD"): string {
	if (value === null) return "—";
	return value.toLocaleString(undefined, { style: "currency", currency, maximumFractionDigits: Math.abs(value) >= 100 ? 0 : 2 });
}

/** SHIELD: the headline total in cents, so it reads the same as Home's and Costs'. */
function cents(value: number, currency = "USD"): string {
	return value.toLocaleString(undefined, { style: "currency", currency, minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function pct(value: number | null): string {
	return value === null ? "—" : `${(value * 100).toFixed(1)}%`;
}

const TH = "px-3 py-2 text-left font-medium";
const TD = "px-3 py-1.5";

type SortKey = keyof Pick<ExecutivePerson, "costOfAi" | "seatCost" | "apiSpend" | "aiLinesWritten" | "aiLinesReworked" | "reworkRate" | "costPerKeptLine">;

export default function ExecutivePage() {
	const m = getMessage();
	const filter = useRootStore(getFilterDetails);
	const pingStatus = useRootStore(getPingStatus);
	const { data, error, fireRequest, isFetched, isLoading } = useFetchWrapper<ExecutiveSummary>();
	const [sort, setSort] = useState<SortKey>("costOfAi");
	const [department, setDepartment] = useState<string>("");
	// SHIELD: the fetch hook keeps the last window's figures on screen while a
	// new window loads (several seconds for 1M). Dim them and say so, as Costs
	// does, rather than show the old window's numbers under the new picker.
	const [refreshing, setRefreshing] = useState(false);

	const load = useCallback(() => {
		setRefreshing(true);
		fireRequest({
			successCb: () => setRefreshing(false),
			failureCb: () => setRefreshing(false),
			body: JSON.stringify(getFilterParamsForDashboard(filter)),
			requestType: "POST",
			url: "/api/executive/summary",
			responseDataKey: "data",
		});
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [filter.timeLimit.start, filter.timeLimit.end]);

	useEffect(() => {
		if (pingStatus !== "pending") load();
	}, [pingStatus, load]);

	const people = useMemo(() => {
		if (!data) return [];
		const rows = department ? data.people.filter((p) => (p.department || "") === department) : data.people;
		return [...rows].sort((a, b) => (b[sort] ?? -1) - (a[sort] ?? -1));
	}, [data, sort, department]);

	const c = data?.currency || "USD";

	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader eyebrow={m.SIDEBAR_MONITOR} title={m.EXECUTIVE_TITLE} description={m.EXECUTIVE_DESCRIPTION} icon={<Briefcase className="h-4 w-4" />} tone={HEADER_TONE} />
			<div className="flex items-center justify-end gap-3 border-b border-stone-200 px-4 py-2 dark:border-stone-800">
				{/* SHIELD: adoption & ROI — who uses which AI app, seats used and unused, time saved (estimates). */}
				<Link href="/adoption" className="mr-auto text-xs font-medium text-sky-700 hover:underline dark:text-sky-400">
					{m.EXEC_ADOPTION_LINK}
				</Link>
				{refreshing && data ? (
					<span role="status" className="flex items-center gap-1.5 text-xs text-stone-500 dark:text-stone-400">
						<Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
						{m.SPEND_REPORT_UPDATING}
					</span>
				) : null}
				<Filter />
			</div>
			<div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				{/* SHIELD: product modules — the briefing is the Security analyst's. */}
				<CrossModulePanel api="/api/analyst/narrative" method="GET" what="briefing">
					<WeeklyBriefingCard />
				</CrossModulePanel>
				{error ? (
					<p className="text-sm text-red-700 dark:text-red-300">{String(error)}</p>
				) : !data ? (
					<IntermediateState type={isLoading || !isFetched ? "loading" : "nodata"} />
				) : (
					<div
						data-testid="executive-figures"
						aria-busy={refreshing}
						className={`flex flex-col gap-4 transition-opacity ${refreshing ? "pointer-events-none opacity-50" : ""}`}
					>
						<div className="grid gap-3 grid-cols-1 sm:grid-cols-2 lg:grid-cols-4">
							<ValueTile
								href="/costs"
								label={m.EXEC_TILE_COST_OF_AI}
								value={cents(data.ai.total, c)}
								hint={(data.ai.apiEstimated ? m.EXEC_TILE_COST_OF_AI_HELP_EST : m.EXEC_TILE_COST_OF_AI_HELP)(cents(data.ai.billedApi, c), cents(data.ai.billedSeats, c), cents(data.ai.cloudAiServices, c))}
							/>
							<ValueTile
								label={m.EXEC_TILE_REWORK}
								value={data.code.reworkCost === null ? `${data.code.reworkHours.toFixed(1)} h` : money(data.code.reworkCost, c)}
								hint={data.code.reworkCost === null ? m.EXEC_TILE_REWORK_HELP_HOURS : m.EXEC_TILE_REWORK_HELP(data.code.reworkHours.toFixed(1))}
								tone="text-amber-700 dark:text-amber-300"
							/>
							<ValueTile href="#exec-by-repo" label={m.EXEC_TILE_KEPT} value={data.code.aiLinesKept.toLocaleString()} hint={m.EXEC_TILE_KEPT_HELP(data.code.aiLinesWritten.toLocaleString(), pct(data.code.reworkRate))} />
							<ValueTile href="#exec-by-repo" label={m.EXEC_TILE_PER_LINE} value={money(data.code.costPerKeptLine, c)} hint={m.EXEC_TILE_PER_LINE_HELP} />
						</div>

						<div className="grid gap-3 grid-cols-1 sm:grid-cols-3">
							<ValueTile
								href="/costs?tab=reconcile"
								label={m.EXEC_TILE_VARIANCE}
								value={data.ai.vendorsConnected ? pct(data.ai.variancePct) : "—"}
								hint={data.ai.vendorsConnected ? m.EXEC_TILE_VARIANCE_HELP(money(data.ai.estimateApi, c)) : m.EXEC_NO_VENDORS}
							/>
							<ValueTile href="/costs?tab=cloud" label={m.EXEC_TILE_CLOUD} value={data.cloud.connected ? money(data.cloud.total, c) : "—"} hint={data.cloud.connected ? m.EXEC_TILE_CLOUD_HELP(pct(data.cloud.aiShare)) : m.EXEC_NO_CLOUD} />
							<ValueTile href="/costs?tab=code#code-findings" label={m.EXEC_TILE_PATTERNS} value={(data.code.findingsAgent + data.code.findingsHuman).toLocaleString()} hint={m.EXEC_TILE_PATTERNS_HELP(data.code.findingsAgent, data.code.findingsHuman)} />
						</div>

						<Panel title={m.EXEC_BY_DEPARTMENT}>
							{data.departments.length ? (
								<div className="overflow-x-auto rounded-md border border-stone-200 dark:border-stone-800">
									<table className="w-full text-xs">
										<thead>
											<tr className="border-b border-stone-200 text-stone-500 dark:border-stone-800">
												<th className={TH}>{m.EXEC_COL_DEPARTMENT}</th>
												<th className={`${TH} text-right`}>{m.EXEC_COL_PEOPLE}</th>
												<th className={`${TH} text-right`}>{m.EXEC_COL_SEATS}</th>
												<th className={`${TH} text-right`}>{m.EXEC_COL_API}</th>
												<th className={`${TH} text-right`}>{m.EXEC_COL_WRITTEN}</th>
												<th className={`${TH} text-right`}>{m.EXEC_COL_REWORKED}</th>
												<th className={`${TH} text-right`}>{m.EXEC_COL_REWORK_COST}</th>
												<th className={`${TH} text-right`}>{m.EXEC_COL_COST_OF_AI}</th>
											</tr>
										</thead>
										<tbody>
											{data.departments.map((d) => (
												<tr
													key={d.department || "-"}
													className={`cursor-pointer border-b border-stone-100 last:border-0 hover:bg-stone-50 dark:border-stone-900 dark:hover:bg-stone-900 ${department === d.department ? "bg-sky-50 dark:bg-sky-950/40" : ""}`}
													onClick={() => setDepartment(department === d.department ? "" : d.department)}
												>
													<td className={`${TD} font-medium text-stone-800 dark:text-stone-200`}>{d.department || m.EXEC_NO_DEPARTMENT}</td>
													<td className={`${TD} text-right`}>{d.people}</td>
													<td className={`${TD} text-right tabular-nums`}>{money(d.seatCost, c)}</td>
													<td className={`${TD} text-right tabular-nums`}>{money(d.apiSpend, c)}</td>
													<td className={`${TD} text-right`}>{d.aiLinesWritten.toLocaleString()}</td>
													<td className={`${TD} text-right`}>{d.aiLinesReworked.toLocaleString()}</td>
													<td className={`${TD} text-right tabular-nums`}>{money(d.reworkCost, c)}</td>
													<td className={`${TD} text-right tabular-nums font-medium`}>{money(d.costOfAi, c)}</td>
												</tr>
											))}
										</tbody>
									</table>
								</div>
							) : (
								<p className="text-sm text-stone-500 dark:text-stone-400">{m.EXEC_NO_PEOPLE}</p>
							)}
						</Panel>

						<Panel
							title={department ? m.EXEC_BY_PERSON_IN(department || m.EXEC_NO_DEPARTMENT) : m.EXEC_BY_PERSON}
							actions={
								<select className="rounded-sm border border-stone-300 bg-transparent px-2 py-1 text-xs dark:border-stone-700" value={sort} onChange={(e) => setSort(e.target.value as SortKey)}>
									<option value="costOfAi">{m.EXEC_COL_COST_OF_AI}</option>
									<option value="seatCost">{m.EXEC_COL_SEATS}</option>
									<option value="apiSpend">{m.EXEC_COL_API}</option>
									<option value="aiLinesWritten">{m.EXEC_COL_WRITTEN}</option>
									<option value="aiLinesReworked">{m.EXEC_COL_REWORKED}</option>
									<option value="reworkRate">{m.EXEC_COL_RATE}</option>
									<option value="costPerKeptLine">{m.EXEC_COL_PER_LINE}</option>
								</select>
							}
						>
							{people.length ? (
								<div className="overflow-x-auto rounded-md border border-stone-200 dark:border-stone-800">
									<table className="w-full text-xs">
										<thead>
											<tr className="border-b border-stone-200 text-stone-500 dark:border-stone-800">
												<th className={TH}>{m.EXEC_COL_PERSON}</th>
												<th className={TH}>{m.EXEC_COL_DEPARTMENT}</th>
												<th className={`${TH} text-right`}>{m.EXEC_COL_SEATS}</th>
												<th className={`${TH} text-right`}>{m.EXEC_COL_API}</th>
												<th className={`${TH} text-right`}>{m.EXEC_COL_WRITTEN}</th>
												<th className={`${TH} text-right`}>{m.EXEC_COL_REWORKED}</th>
												<th className={`${TH} text-right`}>{m.EXEC_COL_RATE}</th>
												<th className={`${TH} text-right`}>{m.EXEC_COL_REWORK_COST}</th>
												<th className={`${TH} text-right`}>{m.EXEC_COL_COST_OF_AI}</th>
												<th className={`${TH} text-right`}>{m.EXEC_COL_PER_LINE}</th>
											</tr>
										</thead>
										<tbody>
											{people.map((p) => (
												<tr key={p.userName} className="border-b border-stone-100 last:border-0 dark:border-stone-900">
													<td className={TD}>
														<EntityLink kind="person" name={p.userName} label={p.displayName || p.userName} />
													</td>
													<td className={`${TD} text-stone-500 dark:text-stone-400`}>{p.department || "—"}</td>
													<td className={`${TD} text-right tabular-nums`}>{money(p.seatCost, c)}</td>
													<td className={`${TD} text-right tabular-nums`} title={p.apiSpendIsEstimate ? m.EXEC_API_ESTIMATED : m.EXEC_API_BILLED}>
														{money(p.apiSpend, c)}
														{p.apiSpendIsEstimate ? <span className="ml-1 text-stone-400">~</span> : null}
													</td>
													<td className={`${TD} text-right`}>{p.aiLinesWritten.toLocaleString()}</td>
													<td className={`${TD} text-right`}>{p.aiLinesReworked.toLocaleString()}</td>
													<td className={`${TD} text-right`}>{pct(p.reworkRate)}</td>
													<td className={`${TD} text-right tabular-nums`}>{money(p.reworkCost, c)}</td>
													<td className={`${TD} text-right tabular-nums font-medium`}>{money(p.costOfAi, c)}</td>
													<td className={`${TD} text-right tabular-nums`}>{money(p.costPerKeptLine, c)}</td>
												</tr>
											))}
										</tbody>
									</table>
								</div>
							) : (
								<p className="text-sm text-stone-500 dark:text-stone-400">{m.EXEC_NO_PEOPLE}</p>
							)}
						</Panel>

						<Panel id="exec-by-repo" title={m.EXEC_BY_REPO}>
							{data.repos.length ? (
								<div className="overflow-x-auto rounded-md border border-stone-200 dark:border-stone-800">
									<table className="w-full text-xs">
										<thead>
											<tr className="border-b border-stone-200 text-stone-500 dark:border-stone-800">
												<th className={TH}>{m.EXEC_COL_REPO}</th>
												<th className={`${TH} text-right`}>{m.EXEC_COL_WRITTEN}</th>
												<th className={`${TH} text-right`}>{m.EXEC_COL_REWORKED}</th>
												<th className={`${TH} text-right`}>{m.EXEC_COL_EVENTS}</th>
												<th className={`${TH} text-right`}>{m.EXEC_COL_FINDINGS}</th>
											</tr>
										</thead>
										<tbody>
											{data.repos.map((r) => (
												<tr key={r.repoKey} className="border-b border-stone-100 last:border-0 dark:border-stone-900">
													<td className={`${TD} font-medium text-stone-800 dark:text-stone-200`}>
														{/* SHIELD: drill-down (F13) — a repository opens its sessions and spend in the spend report. */}
														<Link href={`/costs?${new URLSearchParams({ repo: r.repoKey }).toString()}`} className="text-sky-700 hover:underline dark:text-sky-400">
															{r.repoKey.replace(/^github\.com\//, "")}
														</Link>
													</td>
													<td className={`${TD} text-right`}>{r.aiLinesWritten.toLocaleString()}</td>
													<td className={`${TD} text-right`}>{r.aiLinesReworked.toLocaleString()}</td>
													<td className={`${TD} text-right`}>{r.reworkEvents.toLocaleString()}</td>
													<td className={`${TD} text-right`}>{r.findings.toLocaleString()}</td>
												</tr>
											))}
										</tbody>
									</table>
								</div>
							) : (
								<p className="text-sm text-stone-500 dark:text-stone-400">
									{/* SHIELD: workspace isolation — the cost of code is Engineering's page; the figures above come from it. */}
									{m.EXEC_NO_REPOS}
								</p>
							)}
						</Panel>

						<p className="text-xs text-stone-500 dark:text-stone-400">{m.EXEC_METHOD_NOTE(data.settings.minutesPerLine, data.settings.hourlyRate > 0 ? money(data.settings.hourlyRate, c) : null)}</p>
					</div>
				)}
			</div>
		</div>
	);
}
