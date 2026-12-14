"use client";

/**
 * SHIELD: release tracking — Telemetry → Releases. Pick an application, see
 * its releases, and compare one with the release before it: the regression
 * report. Cost is the SDK's list-price figure and is labelled an estimate.
 */

import { useMemo, type ReactNode } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { GitBranch } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import { Panel } from "@/components/(playground)/compliance/parts";
import getMessage from "@/constants/messages";
import { formatDateTime } from "@/utils/date";
import { cn } from "@/lib/utils";
import { METRIC_DEFINITIONS, MIN_SCORED, type MetricDelta } from "@/lib/platform/releases/compare";
import { releaseTracesHref } from "@/lib/apm/drill";
import { formatReleaseChange, formatReleaseValue } from "@/lib/platform/releases/format";
import type { ReleaseApp, ReleaseComparison, ReleaseRow } from "@/lib/platform/releases/read";
import { useJson } from "./use-json";
// SHIELD: cost behind everything — each release's model usage while live, and its cost per 1,000 calls against the release before.
import CostCell from "@/components/(playground)/cost/cost-cell";
import { formatCost, perThousandChange, usageCostOf } from "@/lib/platform/cost/entity-cost-shared";

const SELECT = "rounded-md border border-stone-200 bg-white px-2 py-1.5 text-sm text-stone-800 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-200";
const HOURS = [1, 6, 24, 72, 168];

function DeltaCell({ delta }: { delta: MetricDelta }) {
	const m = getMessage();
	if (!delta.comparable) return <span className="text-xs text-stone-500 dark:text-stone-400">{m.RELEASES_NOT_ENOUGH_DATA}</span>;
	const text = formatReleaseChange(delta.metric, delta.change, delta.percent);
	return (
		<span
			className={cn(
				"inline-flex items-center gap-1 rounded-sm px-1.5 py-0.5 text-xs font-medium tabular-nums",
				delta.regressed
					? "bg-red-50 text-red-700 dark:bg-red-950/40 dark:text-red-300"
					: delta.direction === "worse"
						? "bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300"
						: delta.direction === "better"
							? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300"
							: "text-stone-600 dark:text-stone-300"
			)}
		>
			{text}
			{delta.regressed ? ` · ${m.RELEASES_REGRESSED}` : delta.direction ? ` · ${m.RELEASES_DIRECTION[delta.direction]}` : ""}
		</span>
	);
}

function ReleaseCell({ href, children }: { href: string | null; children: ReactNode }) {
	if (!href) return <>{children}</>;
	return (
		<Link href={href} className="hover:underline" title={getMessage().RELEASES_OPEN_TRACES}>
			{children}
		</Link>
	);
}

function Comparison({ comparison, threshold, minCalls }: { comparison: ReleaseComparison; threshold: number; minCalls: number }) {
	const m = getMessage();
	const previous = comparison.previous;
	if (!previous) return <p className="text-sm text-stone-600 dark:text-stone-300">{m.RELEASES_NO_PREVIOUS}</p>;
	const regressed = comparison.deltas.filter((d) => d.regressed).length;
	return (
		<div className="space-y-3">
			<p className="text-sm text-stone-600 dark:text-stone-300">
				{m.RELEASES_COMPARISON_INTRO(previous.release, comparison.current.release, comparison.windows.hours)}
			</p>
			<p className={cn("text-sm font-medium", regressed ? "text-red-700 dark:text-red-300" : "text-emerald-700 dark:text-emerald-400")}>
				{regressed ? m.RELEASES_REGRESSIONS_FOUND(regressed, threshold) : m.RELEASES_NO_REGRESSIONS(threshold)}
			</p>
			<div className="overflow-x-auto">
				<table className="w-full text-left text-sm">
					<thead className="text-xs text-stone-500 dark:text-stone-400">
						<tr className="border-b border-stone-200 dark:border-stone-800">
							<th className="py-2 pr-3 font-medium">{m.RELEASES_COLUMN_METRIC}</th>
							<th className="py-2 pr-3 font-medium">{previous.release}</th>
							<th className="py-2 pr-3 font-medium">{comparison.current.release}</th>
							<th className="py-2 pr-3 font-medium">{m.RELEASES_COLUMN_CHANGE}</th>
						</tr>
					</thead>
					<tbody className="text-stone-800 dark:text-stone-200">
						{comparison.deltas.map((d) => (
							<tr key={d.metric} className="border-b border-stone-100 last:border-0 dark:border-stone-800/60">
								<td className="py-2 pr-3">
									<span className="font-medium">{m.RELEASES_METRIC_LABELS[d.metric] || d.metric}</span>
									{d.metric === "cost_per_call" ? (
										<span className="ml-2 rounded-sm bg-stone-100 px-1.5 py-0.5 text-[11px] text-stone-600 dark:bg-stone-800 dark:text-stone-300" title={m.RELEASES_COST_ESTIMATE_HELP}>
											{m.RELEASES_ESTIMATE}
										</span>
									) : null}
								</td>
								{/* SHIELD: drill-down (E15) — each side opens that release's traces over its window. */}
								<td className="py-2 pr-3 tabular-nums">
									<ReleaseCell href={releaseTracesHref(comparison.app, previous.release, comparison.windows.previous)}>{formatReleaseValue(d.metric, d.previous)}</ReleaseCell>
								</td>
								<td className="py-2 pr-3 tabular-nums">
									<ReleaseCell href={releaseTracesHref(comparison.app, comparison.current.release, comparison.windows.current)}>{formatReleaseValue(d.metric, d.current)}</ReleaseCell>
								</td>
								<td className="py-2 pr-3">
									<DeltaCell delta={d} />
								</td>
							</tr>
						))}
					</tbody>
				</table>
			</div>
			<ul className="list-disc space-y-1 pl-5 text-xs text-stone-500 dark:text-stone-400">
				<li>{m.RELEASES_SAMPLES(previous.calls, comparison.current.calls, minCalls)}</li>
				<li>{m.RELEASES_SCORED_SAMPLES(previous.scored, comparison.current.scored, previous.rated, comparison.current.rated, MIN_SCORED)}</li>
				<li>{m.RELEASES_COST_ESTIMATE_HELP}</li>
				<li>{m.RELEASES_SECURITY_WINDOW_HELP}</li>
				<li>{m.RELEASES_DIRECTION_HELP(Object.entries(METRIC_DEFINITIONS).filter(([, d]) => !d.higherIsWorse).map(([k]) => m.RELEASES_METRIC_LABELS[k] || k).join(m.RELEASES_LIST_AND))}</li>
			</ul>
		</div>
	);
}

export default function ReleasesPage() {
	const m = getMessage();
	const router = useRouter();
	const params = useSearchParams();
	const app = params.get("app") || "";
	const release = params.get("release") || "";
	const hours = Number(params.get("hours")) || 24;

	const setParams = (next: Record<string, string | null>) => {
		const q = new URLSearchParams(params.toString());
		for (const [k, v] of Object.entries(next)) {
			if (v) q.set(k, v);
			else q.delete(k);
		}
		router.replace(`/releases?${q.toString()}`, { scroll: false });
	};

	const apps = useJson<{ apps: ReleaseApp[] }>("/api/telemetry/releases");
	const appList = useMemo(() => apps.data?.apps || [], [apps.data]);
	const selectedApp = app || appList.find((a) => a.releases > 0)?.app || appList[0]?.app || "";
	const releases = useJson<{ releases: ReleaseRow[] }>(selectedApp ? `/api/telemetry/releases?app=${encodeURIComponent(selectedApp)}` : null);
	const releaseList = releases.data?.releases || [];
	const selectedRelease = release || releaseList[0]?.release || "";
	const compareUrl =
		selectedApp && selectedRelease
			? `/api/telemetry/releases/compare?app=${encodeURIComponent(selectedApp)}&release=${encodeURIComponent(selectedRelease)}&hours=${hours}`
			: null;
	const comparison = useJson<{ comparison: ReleaseComparison; thresholdPercent: number; minCalls: number }>(compareUrl);

	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={m.NAV_GROUP_BUILD}
				title={m.RELEASES_TITLE}
				description={m.RELEASES_DESCRIPTION}
				icon={<GitBranch className="h-4 w-4" />}
				actions={
					<div className="flex flex-wrap items-center gap-2">
						<label className="flex items-center gap-2 text-xs text-stone-600 dark:text-stone-300">
							{m.RELEASES_APP}
							<select
								className={SELECT}
								value={selectedApp}
								disabled={!appList.length}
								onChange={(e) => setParams({ app: e.target.value, release: null })}
							>
								{appList.map((a) => (
									<option key={a.app} value={a.app}>
										{m.RELEASES_APP_OPTION(a.app, a.releases)}
									</option>
								))}
							</select>
						</label>
						<label className="flex items-center gap-2 text-xs text-stone-600 dark:text-stone-300">
							{m.RELEASES_WINDOW}
							<select className={SELECT} value={String(hours)} onChange={(e) => setParams({ hours: e.target.value })}>
								{HOURS.map((h) => (
									<option key={h} value={h}>
										{m.RELEASES_WINDOW_OPTION(h)}
									</option>
								))}
							</select>
						</label>
					</div>
				}
			/>
			<section className="min-h-0 flex-1 space-y-4 overflow-auto bg-white p-4 dark:bg-stone-950">
				{apps.error ? <p className="text-sm text-red-600 dark:text-red-400">{apps.error}</p> : null}
				{apps.loading && !apps.data ? <p className="text-sm text-stone-500 dark:text-stone-400">{m.RELEASES_LOADING}</p> : null}
				{apps.data && !appList.length ? (
					<Panel title={m.RELEASES_EMPTY_TITLE}>
						<p className="text-sm text-stone-600 dark:text-stone-300">{m.RELEASES_EMPTY_BODY}</p>
					</Panel>
				) : null}
				{selectedApp ? (
					<Panel title={m.RELEASES_LIST_TITLE(selectedApp)}>
						{releases.error ? <p className="text-sm text-red-600 dark:text-red-400">{releases.error}</p> : null}
						{releases.loading && !releases.data ? <p className="text-sm text-stone-500 dark:text-stone-400">{m.RELEASES_LOADING}</p> : null}
						{releases.data && !releaseList.length ? <p className="text-sm text-stone-600 dark:text-stone-300">{m.RELEASES_NO_RELEASES}</p> : null}
						{releaseList.length ? (
							<div className="overflow-x-auto">
								<table className="w-full text-left text-sm">
									<thead className="text-xs text-stone-500 dark:text-stone-400">
										<tr className="border-b border-stone-200 dark:border-stone-800">
											<th className="py-2 pr-3 font-medium">{m.RELEASES_COLUMN_RELEASE}</th>
											<th className="py-2 pr-3 font-medium">{m.RELEASES_COLUMN_FIRST_SEEN}</th>
											<th className="py-2 pr-3 font-medium">{m.RELEASES_COLUMN_LAST_SEEN}</th>
											<th className="py-2 pr-3 text-right font-medium">{m.RELEASES_COLUMN_CALLS}</th>
											<th className="py-2 pr-3 text-right font-medium">{m.RELEASES_COLUMN_ERRORS}</th>
											<th className="py-2 pr-3 text-right font-medium" title={m.COST_RELEASE_TITLE}>
												{m.COST_COLUMN}
											</th>
										</tr>
									</thead>
									<tbody className="text-stone-800 dark:text-stone-200">
										{releaseList.map((r, i) => {
											const change = perThousandChange(r, releaseList[i + 1]);
											return (
											<tr
												key={r.release}
												className={cn(
													"cursor-pointer border-b border-stone-100 last:border-0 hover:bg-stone-50 dark:border-stone-800/60 dark:hover:bg-stone-900",
													r.release === selectedRelease && "bg-stone-50 dark:bg-stone-900"
												)}
												onClick={() => setParams({ app: selectedApp, release: r.release })}
											>
												<td className="py-2 pr-3 font-mono text-xs">
													<button type="button" className="text-left underline-offset-2 hover:underline" aria-pressed={r.release === selectedRelease}>
														{r.release}
													</button>
												</td>
												<td className="py-2 pr-3 text-xs tabular-nums">{formatDateTime(r.firstSeen)}</td>
												<td className="py-2 pr-3 text-xs tabular-nums">{formatDateTime(r.lastSeen)}</td>
												<td className="py-2 pr-3 text-right tabular-nums">{r.calls.toLocaleString()}</td>
												<td className="py-2 pr-3 text-right tabular-nums">{r.errors.toLocaleString()}</td>
												<td className="py-2 pr-3 text-right">
													<CostCell state="ok" cost={usageCostOf(r.cost ?? 0, r.calls, { start: r.firstSeen, end: r.lastSeen })} />
													{change !== null ? (
														<div className={cn("text-[11px] tabular-nums", change > 0 ? "text-amber-700 dark:text-amber-300" : "text-stone-500 dark:text-stone-400")}>
															{m.COST_RELEASE_CHANGE(`${change > 0 ? "+" : change < 0 ? "−" : ""}${formatCost(Math.abs(change))}`)}
														</div>
													) : null}
												</td>
											</tr>
											);
										})}
									</tbody>
								</table>
							</div>
						) : null}
					</Panel>
				) : null}
				{compareUrl ? (
					<Panel
						title={m.RELEASES_COMPARISON_TITLE(selectedRelease)}
						actions={
							<Link href="/alerts/rules" className="text-xs text-stone-600 underline-offset-2 hover:underline dark:text-stone-300">
								{m.RELEASES_ALERT_LINK}
							</Link>
						}
					>
						{comparison.error ? <p className="text-sm text-red-600 dark:text-red-400">{comparison.error}</p> : null}
						{comparison.loading ? <p className="text-sm text-stone-500 dark:text-stone-400">{m.RELEASES_LOADING}</p> : null}
						{comparison.data && !comparison.loading ? (
							<Comparison comparison={comparison.data.comparison} threshold={comparison.data.thresholdPercent} minCalls={comparison.data.minCalls} />
						) : null}
					</Panel>
				) : null}
			</section>
		</div>
	);
}
