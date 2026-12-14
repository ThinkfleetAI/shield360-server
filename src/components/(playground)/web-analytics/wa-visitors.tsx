"use client";

import Link from "next/link";
import { ArrowLeft, ExternalLink, X } from "lucide-react";
import { Empty, useAlertsData } from "@/components/(playground)/alerts/parts";
import { useWorkspaceHref } from "@/components/(playground)/workspaces/use-workspace-href";
import getMessage from "@/constants/messages";
import { traceLogsHref } from "@/lib/platform/logs/links";
import { hasWaFilter, waFilterEntries, type WaFilter, type WaFilterKey } from "@/lib/platform/web-analytics/filters";
import { waQuery, type Subject, type WaRange, type WaTimeline, type WaVisitors } from "@/lib/platform/web-analytics/shared";
import { formatDateTime } from "@/utils/date";
import { ConfidenceBadge, formatCount, formatDuration, LINK, LoadState, MUTED, onKey, ROW, TABLE, TD, TH, THEAD, useCaption } from "./parts";

// SHIELD: web analytics — the Visitors tab (identified visitors, and
// anonymous sessions grouped by fingerprint and address, or address alone,
// narrowed by the drill filter a chart or tile opened it with, shown as
// removable chips) and a visitor's, session's or address's timeline. An address opens its own
// timeline with the Edge requests and RASP findings it sent; every Edge or
// RASP row opens its trace's raw logs.

/** How one filter reads on its chip, in the words the chart it came from used. */
function filterValueLabel(key: WaFilterKey, filter: WaFilter): string {
	const m = getMessage();
	if (key === "bounced") return m.WA_FILTER_BOUNCED(!!filter.bounced);
	if (key === "day") return filter.day ?? "";
	const value = filter[key] ?? "";
	if (key === "referrer") return value || m.WA_REFERRER_DIRECT;
	if (key === "country") return value || m.WA_COUNTRY_UNKNOWN;
	if (key === "device") return m.WA_DEVICE_LABELS[value] ?? (value || m.WA_NONE);
	if (key === "browser") return m.WA_BROWSER_LABELS[value] ?? (value || m.WA_NONE);
	return value || m.WA_NONE;
}

/** The active drill filter as removable chips, with a way to clear them all. */
function FilterChips({ filter, invalid, onRemove, onClear }: { filter: WaFilter; invalid: boolean; onRemove: (key: WaFilterKey) => void; onClear: () => void }) {
	const m = getMessage();
	const entries = waFilterEntries(filter);
	if (!entries.length && !invalid) return null;
	return (
		<div className="flex flex-wrap items-center gap-2">
			{invalid ? <p className={MUTED}>{m.WA_FILTERS_INVALID}</p> : null}
			{entries.length ? <span className={MUTED}>{m.WA_FILTERS_ACTIVE}</span> : null}
			{entries.map(([key]) => {
				const chip = m.WA_FILTER_CHIP(m.WA_FILTER_LABELS[key], filterValueLabel(key, filter));
				return (
					<span key={key} className="inline-flex items-center gap-1 rounded-md border border-sky-200 bg-sky-50 px-2 py-0.5 text-xs text-sky-800 dark:border-sky-900/70 dark:bg-sky-950/40 dark:text-sky-300">
						<span className="max-w-[20rem] truncate">{chip}</span>
						<button type="button" aria-label={m.WA_FILTER_REMOVE(chip)} title={m.WA_FILTER_REMOVE(chip)} onClick={() => onRemove(key)} className="rounded hover:bg-sky-100 dark:hover:bg-sky-900/60">
							<X className="h-3 w-3" aria-hidden />
						</button>
					</span>
				);
			})}
			{entries.length > 1 ? (
				<button type="button" className={LINK} onClick={onClear}>
					{m.WA_FILTERS_CLEAR}
				</button>
			) : null}
		</div>
	);
}

export function WaVisitorsTab({
	range,
	filter,
	filterInvalid,
	onRemoveFilter,
	onClearFilters,
	onOpenSubject,
}: {
	range: WaRange;
	filter: WaFilter;
	filterInvalid: boolean;
	onRemoveFilter: (key: WaFilterKey) => void;
	onClearFilters: () => void;
	onOpenSubject: (s: Subject) => void;
}) {
	const m = getMessage();
	const { period, scope } = useCaption(range);
	const query = new URLSearchParams(waQuery(range));
	for (const [k, v] of waFilterEntries(filter)) query.set(k, v);
	const [load, reload] = useAlertsData<WaVisitors>(`/api/telemetry/web-analytics/visitors?${query.toString()}`);
	const chips = <FilterChips filter={filter} invalid={filterInvalid} onRemove={onRemoveFilter} onClear={onClearFilters} />;
	if (load.state !== "ready")
		return (
			<div className="flex flex-col gap-2">
				{chips}
				<LoadState load={load} onRetry={reload} />
			</div>
		);
	if (!load.data.rows.length)
		return (
			<div className="flex flex-col gap-2">
				{chips}
				<Empty>{hasWaFilter(filter) ? m.WA_VISITORS_FILTERED_EMPTY : m.WA_VISITORS_EMPTY}</Empty>
			</div>
		);
	return (
		<div className="flex flex-col gap-2">
			{chips}
			<p className={MUTED}>{m.CHART_CAPTION({ measure: m.WA_MEASURE_VISITOR_LIST, window: period, scope })}</p>
			{!load.data.clientIps ? <p className={MUTED}>{m.WA_NETWORKS_ONLY}</p> : null}
			<div className={TABLE}>
				<table className="w-full text-left text-sm">
					<thead className={THEAD}>
						<tr>
							<th className={TH}>{m.WA_COL_WHO}</th>
							<th className={TH}>{m.WA_COL_LINKED_BY}</th>
							<th className={TH}>{m.WA_COL_SESSIONS}</th>
							<th className={TH}>{m.WA_COL_VIEWS}</th>
							<th className={TH}>{m.WA_COL_ENGAGED}</th>
							<th className={TH}>{m.WA_COL_LAST_SEEN}</th>
							<th className={TH}>{m.WA_COL_ADDRESS}</th>
						</tr>
					</thead>
					<tbody className="divide-y divide-stone-100 dark:divide-stone-800">
						{load.data.rows.map((r) => {
							const key = `${r.subject.kind}|${r.subject.value}|${r.subject.ip ?? ""}`;
							return (
								<tr key={key} tabIndex={0} className={ROW} onClick={() => onOpenSubject(r.subject)} onKeyDown={onKey(() => onOpenSubject(r.subject))}>
									<td className="max-w-xs truncate px-3 py-2 font-mono text-xs text-stone-900 dark:text-stone-100">{m.WA_SUBJECT_LABEL(r.subject.kind, r.subject.value)}</td>
									<td className={TD}>
										<span className="inline-flex items-center gap-1">
											{m.WA_KIND_LABELS[r.subject.kind]} <ConfidenceBadge confidence={r.confidence} />
										</span>
									</td>
									<td className={TD}>{formatCount(r.sessions)}</td>
									<td className={TD}>{formatCount(r.pageViews)}</td>
									<td className={TD}>{formatDuration(r.engagedMs)}</td>
									<td className={TD}>{formatDateTime(new Date(r.lastSeen).toISOString())}</td>
									<td className={TD}>
										{r.ip ? (
											<button
												type="button"
												className={LINK}
												onClick={(e) => {
													e.stopPropagation();
													onOpenSubject({ kind: "ip", value: r.ip });
												}}
											>
												{r.ip}
											</button>
										) : (
											"—"
										)}
									</td>
								</tr>
							);
						})}
					</tbody>
				</table>
			</div>
		</div>
	);
}

export function WaTimelineView({ subject, range, onBack, onOpenSubject }: { subject: Subject; range: WaRange; onBack: () => void; onOpenSubject: (s: Subject) => void }) {
	const m = getMessage();
	const inWorkspace = useWorkspaceHref();
	const { period, scope } = useCaption(range);
	const [load, reload] = useAlertsData<WaTimeline>(`/api/telemetry/web-analytics/timeline?${waQuery(range, { kind: subject.kind, value: subject.value, ip: subject.ip })}`);
	return (
		<div className="flex flex-col gap-4">
			<div className="flex flex-wrap items-center gap-2">
				<button type="button" onClick={onBack} className="inline-flex items-center gap-1 text-sm text-stone-600 hover:underline dark:text-stone-300">
					<ArrowLeft className="h-4 w-4" aria-hidden />
					{m.WA_BACK_VISITORS}
				</button>
				<h2 className="min-w-0 truncate font-mono text-sm font-semibold text-stone-900 dark:text-stone-100">{m.WA_TIMELINE_TITLE(m.WA_SUBJECT_LABEL(subject.kind, subject.value))}</h2>
			</div>
			<p className={MUTED}>{m.CHART_CAPTION({ measure: m.WA_MEASURE_TIMELINE, window: period, scope })}</p>
			<LoadState load={load} onRetry={reload} />
			{load.state === "ready" ? (
				<>
					<section className="space-y-2">
						<h3 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{m.WA_IDENTIFIERS}</h3>
						<p className={MUTED}>{m.WA_IDENTIFIERS_HELP}</p>
						{!load.data.identifiers.length ? (
							<p className={MUTED}>{m.WA_IDENTIFIERS_EMPTY}</p>
						) : (
							<ul className="flex flex-wrap gap-2">
								{load.data.identifiers.map((i) => {
									const open: Subject | null = i.kind === "visitor_id" ? { kind: "visitor", value: i.value } : i.kind === "session" ? { kind: "session", value: i.value } : i.kind === "ip" ? { kind: "ip", value: i.value } : null;
									const label = (
										<>
											<span className="text-stone-500 dark:text-stone-400">{m.WA_IDENTIFIER_LABELS[i.kind]}</span>
											<span className="max-w-[16rem] truncate font-mono">{i.value}</span>
											<ConfidenceBadge confidence={i.confidence} />
										</>
									);
									const cls = "inline-flex items-center gap-1.5 rounded-md border border-stone-200 bg-white px-2 py-1 text-xs dark:border-stone-800 dark:bg-stone-900";
									return (
										<li key={`${i.kind}|${i.value}`}>
											{open ? (
												<button type="button" className={`${cls} hover:bg-stone-50 dark:hover:bg-stone-800/60`} onClick={() => onOpenSubject(open)}>
													{label}
												</button>
											) : (
												<span className={cls}>{label}</span>
											)}
										</li>
									);
								})}
							</ul>
						)}
					</section>
					<section className="space-y-2">
						<h3 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{m.WA_TIMELINE_VIEWS}</h3>
						{!load.data.views.length ? (
							<Empty>{m.WA_TIMELINE_EMPTY}</Empty>
						) : (
							<ol className="divide-y divide-stone-100 rounded-lg border border-stone-200 bg-white dark:divide-stone-800 dark:border-stone-800 dark:bg-stone-900">
								{load.data.views.map((v) => (
									<li key={v.pageViewId} className="flex flex-col gap-1 px-3 py-2">
										<div className="flex flex-wrap items-center justify-between gap-2">
											<span className="font-mono text-xs text-stone-900 dark:text-stone-100">{v.path}</span>
											<span className={MUTED}>{formatDateTime(new Date(v.at).toISOString())}</span>
										</div>
										<p className={MUTED}>{m.WA_VIEW_SUMMARY(formatDuration(v.engagedMs), v.scrollPct, m.WA_WHERE(v.country, v.device, v.browser))}</p>
										{v.referrer || v.campaign ? <p className={MUTED}>{m.WA_VIEW_ACQUISITION(v.referrer || m.WA_REFERRER_DIRECT, v.campaign)}</p> : null}
										{v.sections.length ? (
											<ul className="flex flex-wrap gap-1">
												{v.sections.map((s) => (
													<li key={s.name} className="rounded bg-stone-100 px-1.5 py-0.5 font-mono text-[11px] text-stone-700 dark:bg-stone-800 dark:text-stone-300">
														{m.WA_SECTION_CHIP(s.name, formatDuration(s.engagedMs))}
													</li>
												))}
											</ul>
										) : null}
									</li>
								))}
							</ol>
						)}
					</section>
					{load.data.securityHidden ? <p className={MUTED}>{m.WA_SECURITY_HIDDEN}</p> : null}
					{load.data.security ? (
						<section className="space-y-2">
							<h3 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{m.WA_SECURITY_TITLE}</h3>
							<p className={MUTED}>{m.CHART_CAPTION({ measure: m.WA_MEASURE_SECURITY, window: period, scope })}</p>
							{!load.data.security.edge.length && !load.data.security.rasp.length ? (
								<Empty>{m.WA_SECURITY_EMPTY}</Empty>
							) : (
								<div className={TABLE}>
									<table className="w-full text-left text-sm">
										<thead className={THEAD}>
											<tr>
												<th className={TH}>{m.WA_COL_TIME}</th>
												<th className={TH}>{m.WA_COL_SOURCE_KIND}</th>
												<th className={TH}>{m.WA_COL_WHAT}</th>
												<th className={TH}>{m.WA_COL_RAW}</th>
											</tr>
										</thead>
										<tbody className="divide-y divide-stone-100 dark:divide-stone-800">
											{[
												...load.data.security.edge.map((e) => ({
													key: `edge|${e.traceId}|${e.at}`,
													at: e.at,
													source: m.WA_SOURCE_EDGE,
													what: m.WA_EDGE_ROW(e.method, e.route, e.status, [...e.findings, ...e.attacks]),
													traceId: e.traceId,
												})),
												...load.data.security.rasp.map((r) => ({ key: `rasp|${r.traceId}|${r.at}|${r.rule}`, at: r.at, source: m.WA_SOURCE_RASP, what: m.WA_RASP_ROW(r.attack, r.app, r.route, r.decision, r.count), traceId: r.traceId })),
											]
												.sort((a, b) => b.at - a.at)
												.map((row) => (
													<tr key={row.key}>
														<td className={TD}>{formatDateTime(new Date(row.at).toISOString())}</td>
														<td className={TD}>{row.source}</td>
														<td className="px-3 py-2 font-mono text-xs text-stone-700 dark:text-stone-300">{row.what}</td>
														<td className={TD}>
															{row.traceId && inWorkspace(traceLogsHref({ traceId: row.traceId, around: row.at })) ? (
																<Link className={LINK} href={inWorkspace(traceLogsHref({ traceId: row.traceId, around: row.at })) as string}>
																	<ExternalLink className="h-3 w-3" aria-hidden />
																	{m.WA_OPEN_RAW}
																</Link>
															) : null}
														</td>
													</tr>
												))}
										</tbody>
									</table>
								</div>
							)}
						</section>
					) : null}
				</>
			) : null}
		</div>
	);
}
