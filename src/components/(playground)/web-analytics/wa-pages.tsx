"use client";

import { useEffect, useRef } from "react";
import { ArrowLeft } from "lucide-react";
import ChartFrame from "@/components/charts/chart-frame";
import { Empty, useAlertsData } from "@/components/(playground)/alerts/parts";
import getMessage from "@/constants/messages";
import { WA_SESSION_SORTS, waQuery, type Subject, type WaPageDetail, type WaPageRow, type WaRange, type WaSessionSort } from "@/lib/platform/web-analytics/shared";
import { formatDateTime } from "@/utils/date";
import { BUTTON_OFF, BUTTON_ON, formatCount, formatDuration, formatPercent, LoadState, MUTED, onKey, ROW, StatTile, TABLE, TD, TH, THEAD, useCaption } from "./parts";

// SHIELD: web analytics — the Pages tab and one page's detail: its section
// funnel in page order and the sessions that viewed it, each opening its
// visitor's timeline. Each page tile opens those sessions ordered by its
// measure (views, newest visitors, engaged time, scroll depth).

export function WaPagesTab({ range, onOpenPage }: { range: WaRange; onOpenPage: (path: string) => void }) {
	const m = getMessage();
	const { period, scope } = useCaption(range);
	const [load, reload] = useAlertsData<WaPageRow[]>(`/api/telemetry/web-analytics/pages?${waQuery(range)}`);
	if (load.state !== "ready") return <LoadState load={load} onRetry={reload} />;
	if (!load.data.length) return <Empty>{m.WA_PAGES_EMPTY}</Empty>;
	return (
		<div className="flex flex-col gap-2">
			<p className={MUTED}>{m.CHART_CAPTION({ measure: m.WA_MEASURE_PAGES, window: period, scope })}</p>
			<div className={TABLE}>
				<table className="w-full text-left text-sm">
					<thead className={THEAD}>
						<tr>
							<th className={TH}>{m.WA_COL_PAGE}</th>
							<th className={TH}>{m.WA_COL_VIEWS}</th>
							<th className={TH}>{m.WA_COL_VISITORS}</th>
							<th className={TH}>{m.WA_COL_ENGAGED}</th>
							<th className={TH}>{m.WA_COL_SCROLL}</th>
							<th className={TH}>{m.WA_COL_EXIT}</th>
						</tr>
					</thead>
					<tbody className="divide-y divide-stone-100 dark:divide-stone-800">
						{load.data.map((p) => (
							<tr key={p.path} tabIndex={0} className={ROW} onClick={() => onOpenPage(p.path)} onKeyDown={onKey(() => onOpenPage(p.path))}>
								<td className="max-w-xs truncate px-3 py-2 font-mono text-xs text-stone-900 dark:text-stone-100" title={p.path}>
									{p.path}
								</td>
								<td className={TD}>{formatCount(p.views)}</td>
								<td className={TD}>{formatCount(p.visitors)}</td>
								<td className={TD}>{formatDuration(p.avgEngagedMs)}</td>
								<td className={TD}>{p.avgScrollPct === null ? "—" : `${p.avgScrollPct}%`}</td>
								<td className={TD}>{formatPercent(p.exitRate)}</td>
							</tr>
						))}
					</tbody>
				</table>
			</div>
		</div>
	);
}

export function WaPageDetailView({
	path,
	range,
	sort,
	onSort,
	onBack,
	onOpenSubject,
}: {
	path: string;
	range: WaRange;
	sort: WaSessionSort;
	onSort: (sort: WaSessionSort) => void;
	onBack: () => void;
	onOpenSubject: (s: Subject) => void;
}) {
	const m = getMessage();
	const { period, scope } = useCaption(range);
	const [load, reload] = useAlertsData<WaPageDetail>(`/api/telemetry/web-analytics/page?${waQuery(range, { path, sort: sort === "recent" ? null : sort })}`);
	const pageScope = m.WA_PAGE_SCOPE(path, scope);
	// A tile drills to the sessions list below, ordered by its measure; bring the list into view once it has loaded.
	const sessionsRef = useRef<HTMLElement>(null);
	const scrollPending = useRef(false);
	const openSessions = (s: WaSessionSort) => {
		scrollPending.current = true;
		onSort(s);
	};
	useEffect(() => {
		if (load.state !== "ready" || !scrollPending.current) return;
		scrollPending.current = false;
		sessionsRef.current?.scrollIntoView?.({ behavior: "smooth", block: "start" });
	}, [load.state]);
	const sortedHeader = (s: WaSessionSort) => (sort === s ? { "aria-sort": "descending" as const, className: `${TH} text-stone-900 dark:text-stone-100` } : { className: TH });
	return (
		<div className="flex flex-col gap-4">
			<div className="flex flex-wrap items-center gap-2">
				<button type="button" onClick={onBack} className="inline-flex items-center gap-1 text-sm text-stone-600 hover:underline dark:text-stone-300">
					<ArrowLeft className="h-4 w-4" aria-hidden />
					{m.WA_BACK_PAGES}
				</button>
				<h2 className="min-w-0 truncate font-mono text-sm font-semibold text-stone-900 dark:text-stone-100" title={path}>
					{path}
				</h2>
			</div>
			<LoadState load={load} onRetry={reload} />
			{load.state === "ready" ? (
				<>
					<div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
						<StatTile label={m.WA_TILE_VIEWS} value={formatCount(load.data.views)} caption={m.CHART_CAPTION({ measure: m.WA_MEASURE_VIEWS, window: period, scope: pageScope })} onOpen={() => openSessions("views")} />
						<StatTile label={m.WA_TILE_VISITORS} value={formatCount(load.data.visitors)} caption={m.CHART_CAPTION({ measure: m.WA_MEASURE_VISITORS, window: period, scope: pageScope })} onOpen={() => openSessions("recent")} />
						<StatTile label={m.WA_TILE_ENGAGED} value={formatDuration(load.data.avgEngagedMs)} caption={m.CHART_CAPTION({ measure: m.WA_MEASURE_ENGAGED, window: period, scope: pageScope })} onOpen={() => openSessions("engaged")} />
						<StatTile
							label={m.WA_TILE_SCROLL}
							value={load.data.avgScrollPct === null ? "—" : `${load.data.avgScrollPct}%`}
							caption={m.CHART_CAPTION({ measure: m.WA_MEASURE_SCROLL, window: period, scope: pageScope })}
							onOpen={() => openSessions("scroll")}
						/>
					</div>
					<ChartFrame
						title={m.WA_FUNNEL_TITLE}
						measure={m.WA_MEASURE_FUNNEL}
						period={period}
						scope={pageScope}
						state={load.data.sections.length ? "ready" : "empty"}
						empty={m.WA_FUNNEL_EMPTY}
						hint={m.WA_FUNNEL_HINT}
						table={
							<table className="w-full text-left text-xs">
								<thead className={THEAD}>
									<tr>
										<th className={TH}>{m.WA_COL_SECTION}</th>
										<th className={TH}>{m.WA_COL_SHARE}</th>
										<th className={TH}>{m.WA_COL_VIEWS}</th>
										<th className={TH}>{m.WA_COL_SECTION_ENGAGED}</th>
										<th className={TH}>{m.WA_COL_FIRST_SEEN}</th>
									</tr>
								</thead>
								<tbody>
									{load.data.sections.map((s) => (
										<tr key={s.name}>
											<td className={TD}>{s.name}</td>
											<td className={TD}>{formatPercent(s.share)}</td>
											<td className={TD}>{formatCount(s.views)}</td>
											<td className={TD}>{formatDuration(s.avgEngagedMs)}</td>
											<td className={TD}>{formatDuration(s.avgFirstMs)}</td>
										</tr>
									))}
								</tbody>
							</table>
						}
					>
						<ol className="flex flex-col gap-1.5" aria-label={m.WA_FUNNEL_TITLE}>
							{load.data.sections.map((s) => (
								<li key={s.name} className="relative flex items-center gap-2 overflow-hidden rounded px-2 py-1 text-sm text-stone-800 dark:text-stone-200">
									<span aria-hidden className="absolute inset-y-0 left-0 rounded bg-sky-100 dark:bg-sky-950/60" style={{ width: `${s.share * 100}%` }} />
									<span className="relative z-10 min-w-0 flex-1 truncate font-mono text-xs">{s.name}</span>
									<span className="relative z-10 shrink-0 tabular-nums">{formatPercent(s.share)}</span>
									<span className="relative z-10 shrink-0 text-xs text-stone-500 dark:text-stone-400">{m.WA_SECTION_ENGAGED(formatDuration(s.avgEngagedMs))}</span>
								</li>
							))}
						</ol>
					</ChartFrame>
					<section ref={sessionsRef} className="space-y-2">
						<h3 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{m.WA_PAGE_SESSIONS}</h3>
						<p className={MUTED}>{m.WA_PAGE_SESSIONS_HELP}</p>
						<div className="flex flex-wrap items-center gap-1" role="tablist" aria-label={m.WA_SESSIONS_ORDER}>
							{WA_SESSION_SORTS.map((s) => (
								<button key={s} type="button" role="tab" aria-selected={sort === s} onClick={() => onSort(s)} className={`rounded-md border px-2 py-0.5 text-xs ${sort === s ? BUTTON_ON : BUTTON_OFF}`}>
									{m.WA_SESSIONS_SORT_LABELS[s]}
								</button>
							))}
						</div>
						{!load.data.sessions.length ? (
							<Empty>{m.WA_PAGE_SESSIONS_EMPTY}</Empty>
						) : (
							<div className={TABLE}>
								<table className="w-full text-left text-sm">
									<thead className={THEAD}>
										<tr>
											<th {...sortedHeader("recent")}>{m.WA_COL_STARTED}</th>
											<th className={TH}>{m.WA_COL_WHO}</th>
											<th {...sortedHeader("views")}>{m.WA_COL_VIEWS}</th>
											<th {...sortedHeader("engaged")}>{m.WA_COL_ENGAGED}</th>
											<th {...sortedHeader("scroll")}>{m.WA_COL_SCROLL}</th>
											<th className={TH}>{m.WA_COL_WHERE}</th>
										</tr>
									</thead>
									<tbody className="divide-y divide-stone-100 dark:divide-stone-800">
										{load.data.sessions.map((s) => (
											<tr key={s.session} tabIndex={0} className={ROW} onClick={() => onOpenSubject(s.subject)} onKeyDown={onKey(() => onOpenSubject(s.subject))}>
												<td className={TD}>{formatDateTime(new Date(s.startedAt).toISOString())}</td>
												<td className="px-3 py-2 font-mono text-xs text-stone-900 dark:text-stone-100">{m.WA_SUBJECT_LABEL(s.subject.kind, s.subject.value)}</td>
												<td className={TD}>{formatCount(s.pageViews)}</td>
												<td className={TD}>{formatDuration(s.engagedMs)}</td>
												<td className={TD}>{s.scrollPct === null ? "—" : `${s.scrollPct}%`}</td>
												<td className={TD}>{m.WA_WHERE(s.country, s.device, s.browser)}</td>
											</tr>
										))}
									</tbody>
								</table>
							</div>
						)}
					</section>
				</>
			) : null}
		</div>
	);
}
