"use client";

/**
 * SHIELD: Adoption & ROI.
 *
 * Who uses which AI app and how much, per app and per department, against
 * the seats paid for; what unused seats cost (from the ledger); what AI
 * costs per active person; and the time it is estimated to save, from
 * assumptions an administrator sets. Estimates are labelled as such, shown
 * with their assumptions and never added to spend. People are counted, not
 * listed. Drilled into from the Executive page.
 */

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Download, Loader2, Users } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import Filter from "@/components/(playground)/filter";
import IntermediateState from "@/components/(playground)/intermediate-state";
import { Panel, ValueTile } from "@/components/(playground)/compliance/parts";
import ProvenanceRecordingCard from "@/components/(playground)/provenance/provenance-recording-card";
import { useDemoReadOnly } from "@/components/(playground)/demo/demo-read-only";
import RoiAssumptionsEditor from "@/components/(playground)/adoption/roi-assumptions-editor";
import getMessage from "@/constants/messages";
import { getFilterParamsForDashboard } from "@/helpers/client/filter";
import type { AdoptionReport } from "@/lib/platform/adoption/compose";
import { getPingStatus } from "@/selectors/database-config";
import { getFilterDetails, getUpdateFilter } from "@/selectors/filter";
import { useRootStore } from "@/store";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

const HEADER_TONE = "border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-900 dark:bg-sky-950 dark:text-sky-300";
const ESTIMATE_TONE = "text-amber-700 dark:text-amber-300";
// One hue for a single series: sky-600 on light, sky-500 on dark.
const CHART_VARS = "[--adoption-bar:#0284c7] dark:[--adoption-bar:#0ea5e9]";
const TH = "px-3 py-2 text-left font-medium";
const TD = "px-3 py-1.5";
const ROW = "border-b border-stone-100 last:border-0 dark:border-stone-900";

const shortDay = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });

function exportHref(report: AdoptionReport, format: "pdf" | "csv") {
	const q = new URLSearchParams({ format, start: report.window.start, end: report.window.end });
	return `/api/adoption/export?${q.toString()}`;
}

function Table({ headers, children, numeric }: { headers: string[]; children: React.ReactNode; numeric?: number[] }) {
	return (
		<div className="overflow-x-auto rounded-md border border-stone-200 dark:border-stone-800">
			<table className="w-full text-xs">
				<thead>
					<tr className="border-b border-stone-200 text-stone-500 dark:border-stone-800 dark:text-stone-400">
						{headers.map((h, i) => (
							<th key={h} className={`${TH} ${numeric?.includes(i) ? "text-right" : ""}`}>
								{h}
							</th>
						))}
					</tr>
				</thead>
				<tbody className="text-stone-800 dark:text-stone-200">{children}</tbody>
			</table>
		</div>
	);
}

function Empty({ text }: { text: string }) {
	return <p className="text-sm text-stone-500 dark:text-stone-400">{text}</p>;
}

export default function AdoptionPage() {
	const m = getMessage();
	const demo = useDemoReadOnly();
	const filter = useRootStore(getFilterDetails);
	const pingStatus = useRootStore(getPingStatus);
	// SHIELD: drill-down (F14) — a trend day narrows the page to that day.
	const updateFilter = useRootStore(getUpdateFilter);
	const narrowToDay = (day: string) => {
		const start = new Date(`${day.slice(0, 10)}T00:00:00.000Z`);
		if (Number.isFinite(start.getTime())) updateFilter("timeLimit.type", "CUSTOM", { start, end: new Date(start.getTime() + 86_400_000 - 1) });
	};
	const { data, error, fireRequest, isFetched, isLoading } = useFetchWrapper<AdoptionReport>();
	const [refreshing, setRefreshing] = useState(false);
	const [showTrail, setShowTrail] = useState(false);

	const load = useCallback(() => {
		setRefreshing(true);
		fireRequest({
			successCb: () => setRefreshing(false),
			failureCb: () => setRefreshing(false),
			body: JSON.stringify(getFilterParamsForDashboard(filter)),
			requestType: "POST",
			url: "/api/adoption/summary",
			responseDataKey: "data",
		});
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [filter.timeLimit.start, filter.timeLimit.end]);

	useEffect(() => {
		if (pingStatus !== "pending") load();
	}, [pingStatus, load]);

	const c = data?.currency || "USD";
	const money = (v: number | null) => (v === null ? "—" : m.ADOPTION_MONEY(v, c));
	const pct = (v: number | null) => m.ADOPTION_PCT(v);
	const t = data?.totals;

	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader eyebrow={m.SIDEBAR_MONITOR} title={m.ADOPTION_TITLE} description={m.ADOPTION_DESCRIPTION} icon={<Users className="h-4 w-4" />} tone={HEADER_TONE} />
			<div className="flex flex-wrap items-center justify-end gap-3 border-b border-stone-200 px-4 py-2 dark:border-stone-800">
				{refreshing && data ? (
					<span role="status" className="flex items-center gap-1.5 text-xs text-stone-500 dark:text-stone-400">
						<Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
						{m.ADOPTION_UPDATING}
					</span>
				) : null}
				{data ? (
					<span className="flex items-center gap-1.5 text-xs text-stone-600 dark:text-stone-300">
						<Download className="h-3.5 w-3.5" aria-hidden="true" />
						{m.ADOPTION_EXPORT}:
						<a href={exportHref(data, "pdf")} className="font-medium text-sky-700 hover:underline dark:text-sky-400">
							{m.ADOPTION_EXPORT_PDF}
						</a>
						·
						<a href={exportHref(data, "csv")} className="font-medium text-sky-700 hover:underline dark:text-sky-400">
							{m.ADOPTION_EXPORT_CSV}
						</a>
					</span>
				) : null}
				<Filter />
			</div>
			<div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				{/* SHIELD: a read-only demo visitor cannot turn it on, so it is not offered. */}
				{demo ? null : <ProvenanceRecordingCard variant="prompt" onChange={() => load()} />}
				{error ? (
					<p role="alert" className="text-sm text-red-700 dark:text-red-300">
						{String(error)}
					</p>
				) : !data || !t ? (
					<IntermediateState type={isLoading || !isFetched ? "loading" : "nodata"} />
				) : (
					<div data-testid="adoption-figures" aria-busy={refreshing} className={`flex flex-col gap-4 transition-opacity ${refreshing ? "pointer-events-none opacity-50" : ""}`}>
						<div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
							{/* SHIELD: workspace isolation — the people list is Security's page; Finance's own view of the people is their spend. */}
							<ValueTile href="/costs" label={m.ADOPTION_TILE_ACTIVE} value={t.activeUsers.toLocaleString()} hint={m.ADOPTION_TILE_ACTIVE_HELP(t.previousActiveUsers, t.dau, t.wau, t.mau)} />
							<ValueTile
								href="/costs?tab=subscriptions"
								label={m.ADOPTION_TILE_ADOPTION}
								value={pct(t.adoptionRate)}
								hint={t.licensedSeats ? m.ADOPTION_TILE_ADOPTION_HELP(t.activeSeatHolders, t.licensedSeats) : m.ADOPTION_NO_SEATS}
							/>
							<ValueTile href="/costs?tab=subscriptions" label={m.ADOPTION_TILE_UNUSED} value={money(t.unusedSeatCost)} hint={m.ADOPTION_TILE_UNUSED_HELP(t.unusedSeats)} tone="text-orange-700 dark:text-orange-300" />
							<ValueTile
								href="/costs"
								label={m.ADOPTION_TILE_COST_PER_USER}
								value={money(t.costPerActiveUser)}
								hint={t.spendEstimated > 0 ? m.ADOPTION_TILE_COST_PER_USER_HELP_EST(money(t.spend), money(t.spendEstimated)) : m.ADOPTION_TILE_COST_PER_USER_HELP(money(t.spend))}
							/>
						</div>
						<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
							<ValueTile href="#adoption-use-cases"
								label={m.ADOPTION_ESTIMATE_LABEL(m.ADOPTION_TILE_HOURS)}
								value={data.roi.configured ? m.ADOPTION_HOURS(data.roi.hoursSaved) : "—"}
								hint={data.roi.configured ? m.ADOPTION_TILE_HOURS_HELP : m.ADOPTION_ROI_NOT_CONFIGURED}
								tone={ESTIMATE_TONE}
							/>
							<ValueTile href="#adoption-use-cases"
								label={m.ADOPTION_ESTIMATE_LABEL(m.ADOPTION_TILE_VALUE)}
								value={money(data.roi.valueEstimate)}
								hint={data.roi.hourlyRate > 0 ? m.ADOPTION_TILE_VALUE_HELP(money(data.roi.hourlyRate)) : m.ADOPTION_TILE_VALUE_NO_RATE}
								tone={ESTIMATE_TONE}
							/>
						</div>
						<p className="text-xs text-stone-500 dark:text-stone-400">{m.ADOPTION_NOT_SPEND}</p>

						<Panel title={m.ADOPTION_SECTION_TREND}>
							{data.trend.some((d) => d.activeUsers > 0) ? (
								<div className={`h-56 w-full ${CHART_VARS}`} role="img" aria-label={m.ADOPTION_TREND_ARIA(t.dau)}>
									<ResponsiveContainer width="100%" height="100%">
										<BarChart
											data={data.trend}
											margin={{ top: 8, right: 8, bottom: 0, left: -16 }}
											className="cursor-pointer"
											onClick={(state) => {
												const day = (state as { activeLabel?: string } | null)?.activeLabel;
												if (day) narrowToDay(String(day));
											}}
										>
											<CartesianGrid strokeDasharray="3 3" vertical={false} className="stroke-stone-200 dark:stroke-stone-800" />
											<XAxis dataKey="day" tickFormatter={shortDay} tick={{ fontSize: 11 }} className="fill-stone-500" />
											<YAxis allowDecimals={false} tick={{ fontSize: 11 }} className="fill-stone-500" />
											<Tooltip labelFormatter={(d) => shortDay(String(d))} formatter={(v) => [String(v), m.ADOPTION_TREND_SERIES]} />
											<Bar dataKey="activeUsers" fill="var(--adoption-bar)" radius={[2, 2, 0, 0]} />
										</BarChart>
									</ResponsiveContainer>
								</div>
							) : (
								<Empty text={m.ADOPTION_NO_ACTIVITY} />
							)}
						</Panel>

						<Panel title={m.ADOPTION_SECTION_APPS}>
							{data.apps.length ? (
								<Table
									headers={[m.ADOPTION_COL_APP, m.ADOPTION_COL_ACTIVE, m.ADOPTION_COL_PREVIOUS, m.ADOPTION_COL_DAU, m.ADOPTION_COL_WAU, m.ADOPTION_COL_MAU, m.ADOPTION_COL_STICKINESS, m.ADOPTION_COL_DAYS_PER_USER, m.ADOPTION_COL_DEPTH, m.ADOPTION_ESTIMATE_LABEL(m.ADOPTION_COL_HOURS)]}
									numeric={[1, 2, 3, 4, 5, 6, 7, 8, 9]}
								>
									{data.apps.map((a) => (
										<tr key={a.key} className={ROW}>
											<td className={`${TD} font-medium`}>{m.ADOPTION_APP_LABEL(a.label, a.source)}</td>
											<td className={`${TD} text-right tabular-nums`}>{a.activeUsers}</td>
											<td className={`${TD} text-right tabular-nums text-stone-500 dark:text-stone-400`}>{a.previousActiveUsers}</td>
											<td className={`${TD} text-right tabular-nums`}>{a.dau}</td>
											<td className={`${TD} text-right tabular-nums`}>{a.wau}</td>
											<td className={`${TD} text-right tabular-nums`}>{a.mau}</td>
											<td className={`${TD} text-right tabular-nums`}>{pct(a.stickiness)}</td>
											<td className={`${TD} text-right tabular-nums`}>{a.activeDaysPerUser ?? "—"}</td>
											<td className={`${TD} text-right tabular-nums`}>{a.activityPerUser === null ? "—" : m.ADOPTION_DEPTH(a.activityPerUser, a.source)}</td>
											<td className={`${TD} text-right tabular-nums ${ESTIMATE_TONE}`}>{m.ADOPTION_HOURS(a.hoursSaved)}</td>
										</tr>
									))}
								</Table>
							) : (
								<Empty text={m.ADOPTION_NO_ACTIVITY} />
							)}
						</Panel>

						<Panel
							title={m.ADOPTION_SECTION_SEATS}
							actions={
								<Link href="/costs?tab=subscriptions" className="text-xs font-medium text-sky-700 hover:underline dark:text-sky-400">
									{m.ADOPTION_MANAGE_SEATS}
								</Link>
							}
						>
							{data.seats.length ? (
								<>
									<Table
										headers={[m.ADOPTION_COL_SUBSCRIPTION, m.ADOPTION_COL_SEATS, m.ADOPTION_COL_ACTIVE_HOLDERS, m.ADOPTION_COL_ADOPTION, m.ADOPTION_COL_SEAT_COST, m.ADOPTION_COL_UNUSED_COST, m.ADOPTION_COL_COST_PER_USER]}
										numeric={[1, 2, 3, 4, 5, 6]}
									>
										{data.seats.map((s) => (
											<tr key={s.subscriptionId} className={ROW} title={s.detail}>
												<td className={`${TD} font-medium`}>{s.plan ? `${s.name} (${s.plan})` : s.name}</td>
												<td className={`${TD} text-right tabular-nums`}>{Math.max(s.seatsPurchased, s.seatsHeld)}</td>
												<td className={`${TD} text-right tabular-nums`}>{s.activeHolders}</td>
												<td className={`${TD} text-right tabular-nums`}>{pct(s.adoptionRate)}</td>
												<td className={`${TD} text-right tabular-nums`}>{money(s.seatCost)}</td>
												<td className={`${TD} text-right tabular-nums text-orange-700 dark:text-orange-300`}>{money(s.unusedSeatCost)}</td>
												<td className={`${TD} text-right tabular-nums`}>{money(s.costPerActiveUser)}</td>
											</tr>
										))}
									</Table>
									<p className="mt-2 text-xs text-stone-500 dark:text-stone-400">{m.ADOPTION_SEATS_FOOTNOTE}</p>
								</>
							) : (
								<Empty text={m.ADOPTION_NO_SEATS} />
							)}
						</Panel>

						<Panel title={m.ADOPTION_SECTION_DEPARTMENTS}>
							{!data.directoryConnected ? <p className="mb-2 text-xs text-stone-500 dark:text-stone-400">{m.ADOPTION_NO_DIRECTORY}</p> : null}
							{data.departments.length ? (
								<Table
									headers={[m.ADOPTION_COL_DEPARTMENT, m.ADOPTION_COL_ACTIVE, m.ADOPTION_COL_PEOPLE, m.ADOPTION_COL_ADOPTION, m.ADOPTION_COL_DAYS_PER_USER, m.ADOPTION_COL_COST, m.ADOPTION_COL_COST_PER_USER, m.ADOPTION_ESTIMATE_LABEL(m.ADOPTION_COL_HOURS)]}
									numeric={[1, 2, 3, 4, 5, 6, 7]}
								>
									{data.departments.map((d) => (
										<tr key={d.department} className={ROW}>
											<td className={`${TD} font-medium`}>
												<Link href={`/costs?${new URLSearchParams({ team: d.department }).toString()}`} className="text-sky-700 hover:underline dark:text-sky-400">
													{d.department}
												</Link>
											</td>
											<td className={`${TD} text-right tabular-nums`}>{d.activeUsers}</td>
											<td className={`${TD} text-right tabular-nums`}>{d.people ?? "—"}</td>
											<td className={`${TD} text-right tabular-nums`}>{pct(d.adoptionRate)}</td>
											<td className={`${TD} text-right tabular-nums`}>{d.activeDaysPerUser ?? "—"}</td>
											<td className={`${TD} text-right tabular-nums`} title={d.costEstimated ? m.ADOPTION_DEPT_COST_ESTIMATED(money(d.costEstimated)) : undefined}>
												{money(d.cost)}
												{d.costEstimated ? <span className="ml-1 text-stone-400">~</span> : null}
											</td>
											<td className={`${TD} text-right tabular-nums`}>{money(d.costPerActiveUser)}</td>
											<td className={`${TD} text-right tabular-nums ${ESTIMATE_TONE}`}>{m.ADOPTION_HOURS(d.hoursSaved)}</td>
										</tr>
									))}
								</Table>
							) : (
								<Empty text={m.ADOPTION_NO_ACTIVITY} />
							)}
						</Panel>

						<Panel id="adoption-use-cases" title={m.ADOPTION_SECTION_USE_CASES}>
							{!data.provenance.recording && !demo ? <p className="mb-2 text-xs text-stone-500 dark:text-stone-400">{m.ADOPTION_USE_CASES_NEED_PROVENANCE}</p> : null}
							{data.useCases.length ? (
								<Table
									headers={[m.ADOPTION_COL_USE_CASE, m.ADOPTION_COL_ACTIONS, m.ADOPTION_COL_PEOPLE_ACTIVE, m.ADOPTION_COL_MINUTES, m.ADOPTION_ESTIMATE_LABEL(m.ADOPTION_COL_HOURS)]}
									numeric={[1, 2, 3, 4]}
								>
									{data.useCases.map((u) => (
										<tr key={u.actionType} className={ROW}>
											<td className={`${TD} font-medium`}>{m.ADOPTION_USE_CASE_LABEL(u.actionType)}</td>
											<td className={`${TD} text-right tabular-nums`}>{u.actions.toLocaleString()}</td>
											<td className={`${TD} text-right tabular-nums`}>{u.people}</td>
											<td className={`${TD} text-right tabular-nums`}>{u.minutes === null ? m.ADOPTION_NO_ASSUMPTION : m.ADOPTION_MINUTES(u.minutes)}</td>
											<td className={`${TD} text-right tabular-nums ${ESTIMATE_TONE}`}>{m.ADOPTION_HOURS(u.hoursSaved)}</td>
										</tr>
									))}
								</Table>
							) : (
								<Empty text={m.ADOPTION_NO_ACTIVITY} />
							)}
							<p className="mt-2 text-xs text-stone-500 dark:text-stone-400">{m.ADOPTION_ROI_FOOTNOTE}</p>
						</Panel>

						<RoiAssumptionsEditor onSaved={() => load()} />

						<Panel
							title={m.ADOPTION_SECTION_TRAIL}
							actions={
								<button type="button" className="text-xs font-medium text-sky-700 hover:underline dark:text-sky-400" aria-expanded={showTrail} onClick={() => setShowTrail((v) => !v)}>
									{showTrail ? m.ADOPTION_TRAIL_HIDE : m.ADOPTION_TRAIL_SHOW}
								</button>
							}
						>
							{showTrail ? (
								<Table headers={[m.ADOPTION_COL_FIGURE, m.ADOPTION_COL_VALUE, m.ADOPTION_COL_FORMULA, m.ADOPTION_COL_INPUTS, m.ADOPTION_COL_SOURCE, m.ADOPTION_COL_BASIS]}>
									{data.trail.map((e, i) => (
										<tr key={`${e.figure}-${i}`} className={ROW}>
											<td className={`${TD} font-medium`}>{e.figure}</td>
											<td className={`${TD} tabular-nums`}>{e.value}</td>
											<td className={TD}>{e.formula}</td>
											<td className={`${TD} text-stone-500 dark:text-stone-400`}>{e.inputs}</td>
											<td className={`${TD} text-stone-500 dark:text-stone-400`}>{e.source}</td>
											<td className={`${TD} ${e.basis === "estimate" || e.basis === "assumption" ? ESTIMATE_TONE : ""}`}>{m.ADOPTION_BASIS_LABELS[e.basis]}</td>
										</tr>
									))}
								</Table>
							) : (
								<Empty text={m.ADOPTION_TRAIL_SUMMARY(data.trail.length)} />
							)}
							<p className={`mt-2 text-xs ${data.checks.seatsMatchLedger ? "text-stone-500 dark:text-stone-400" : "text-red-700 dark:text-red-300"}`}>
								{data.checks.seatsMatchLedger ? m.ADOPTION_CHECK_OK : m.ADOPTION_CHECK_FAILED}
							</p>
						</Panel>
						<p className="text-xs text-stone-500 dark:text-stone-400">{m.ADOPTION_PEOPLE_NOTE}</p>
					</div>
				)}
			</div>
		</div>
	);
}
