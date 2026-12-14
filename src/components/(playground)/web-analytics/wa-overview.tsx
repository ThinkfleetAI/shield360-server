"use client";

import { Bar, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import ChartFrame from "@/components/charts/chart-frame";
import { useAlertsData } from "@/components/(playground)/alerts/parts";
import getMessage from "@/constants/messages";
import type { WaFilter } from "@/lib/platform/web-analytics/filters";
import { waQuery, type WaOverview, type WaRange } from "@/lib/platform/web-analytics/shared";
import { formatCount, formatDuration, formatPercent, LoadState, onKey, ROW, SetupState, StatTile, TD, TH, THEAD, useCaption } from "./parts";

// SHIELD: web analytics — the Overview tab: the headline figures, each
// labelled with its measure, window and scope, and the daily trend. A tile
// opens the list behind it: the bounce rate opens the sessions that bounced,
// and a day of the trend (a bar, a point or a table row) opens that day's
// visitors.

export default function WaOverviewTab({ range, onOpen, onOpenVisitors }: { range: WaRange; onOpen: (tab: "pages" | "visitors") => void; onOpenVisitors: (filter: WaFilter) => void }) {
	const m = getMessage();
	const { period, scope } = useCaption(range);
	const [load, reload] = useAlertsData<WaOverview>(`/api/telemetry/web-analytics?${waQuery(range)}`);
	if (load.state !== "ready") return <LoadState load={load} onRetry={reload} />;
	const d = load.data;
	if (!d.enabled && !d.pageViews) return <SetupState disabled />;
	if (!d.pageViews) return <SetupState disabled={false} />;
	const caption = (measure: string) => m.CHART_CAPTION({ measure, window: period, scope });
	const openDay = (day: unknown) => {
		if (typeof day === "string" && day) onOpenVisitors({ day });
	};
	return (
		<div className="flex flex-col gap-4">
			<div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
				<StatTile label={m.WA_TILE_VISITORS} value={formatCount(d.visitors)} caption={caption(m.WA_VISITORS_SPLIT(d.identifiedVisitors, d.anonymousSessions))} onOpen={() => onOpen("visitors")} />
				<StatTile label={m.WA_TILE_VIEWS} value={formatCount(d.pageViews)} caption={caption(m.WA_MEASURE_VIEWS)} onOpen={() => onOpen("pages")} />
				<StatTile label={m.WA_TILE_ENGAGED} value={formatDuration(d.avgEngagedMs)} caption={caption(m.WA_MEASURE_ENGAGED)} onOpen={() => onOpen("pages")} />
				<StatTile label={m.WA_TILE_BOUNCE} value={formatPercent(d.bounceRate)} caption={caption(m.WA_MEASURE_BOUNCE)} onOpen={() => onOpenVisitors({ bounced: true })} />
				<StatTile label={m.WA_TILE_LIVE} value={formatCount(d.liveVisitors)} caption={m.CHART_CAPTION({ measure: m.WA_MEASURE_VISITORS, window: m.WA_LIVE_WINDOW, scope })} onOpen={() => onOpen("visitors")} />
			</div>
			<ChartFrame
				title={m.WA_TREND_TITLE}
				measure={m.WA_MEASURE_TREND}
				period={period}
				scope={scope}
				state={d.days.length ? "ready" : "empty"}
				empty={m.WA_TREND_EMPTY}
				hint={m.WA_TREND_HINT}
				table={
					<table className="w-full text-left text-xs">
						<thead className={THEAD}>
							<tr>
								<th className={TH}>{m.WA_COL_DAY}</th>
								<th className={TH}>{m.WA_COL_VIEWS}</th>
								<th className={TH}>{m.WA_COL_VISITORS}</th>
							</tr>
						</thead>
						<tbody>
							{d.days.map((r) => (
								<tr key={r.day} tabIndex={0} className={ROW} aria-label={m.WA_OPEN_DAY(r.day)} onClick={() => openDay(r.day)} onKeyDown={onKey(() => openDay(r.day))}>
									<td className={TD}>{r.day}</td>
									<td className={TD}>{formatCount(r.views)}</td>
									<td className={TD}>{formatCount(r.visitors)}</td>
								</tr>
							))}
						</tbody>
					</table>
				}
			>
				<div className="h-56 w-full">
					<ResponsiveContainer width="100%" height="100%">
						<ComposedChart data={d.days} margin={{ top: 8, right: 8, bottom: 0, left: 0 }} className="cursor-pointer" onClick={(state) => openDay(state?.activeLabel)}>
							<CartesianGrid strokeDasharray="3 3" vertical={false} />
							<XAxis dataKey="day" tick={{ fontSize: 11 }} />
							<YAxis tick={{ fontSize: 11 }} allowDecimals={false} width={40} />
							<Tooltip />
							<Bar dataKey="views" name={m.WA_COL_VIEWS} fill="#7dd3fc" />
							<Line dataKey="visitors" name={m.WA_COL_VISITORS} stroke="#0369a1" dot={false} />
						</ComposedChart>
					</ResponsiveContainer>
				</div>
			</ChartFrame>
			<p className="text-xs text-stone-500 dark:text-stone-400">{m.WA_OVERVIEW_NOTE}</p>
		</div>
	);
}
