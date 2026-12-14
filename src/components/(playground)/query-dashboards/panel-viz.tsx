"use client";

// SHIELD: query dashboards — how a panel draws an engine answer: time series
// (lines or stacked areas), bar, stat with sparkline, gauge, table, pie,
// heatmap, and (more panel types) bar gauge, top list, histogram, state
// timeline and scatter. Value mappings and thresholds color every numeric
// panel; the legend can sit below, beside or be hidden. Colors come from the
// app's palette and work in light and dark.

import { useMemo, type ReactNode } from "react";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Line, LineChart, Pie, PieChart, ReferenceLine, ResponsiveContainer, Scatter, ScatterChart, Tooltip, XAxis, YAxis } from "recharts";
import { Table } from "@/components/application/table/table";
import getMessage from "@/constants/messages";
import type { Panel, ThresholdColor } from "@/lib/query-dashboards/definition";
import { displayValue, formatValue, heatmapRows, histogramBins, rankSeries, reduceValues, scatterPoints, seriesOf, stateSegments, type NamedSeries } from "@/lib/query-dashboards/format";
import type { PanelData } from "@/lib/query-dashboards/loading";

export const SERIES_CLASSES = [
	"text-brand-600 dark:text-brand-400",
	"text-sky-600 dark:text-sky-400",
	"text-emerald-600 dark:text-emerald-400",
	"text-violet-600 dark:text-violet-400",
	"text-amber-600 dark:text-amber-400",
	"text-rose-600 dark:text-rose-400",
	"text-teal-600 dark:text-teal-400",
	"text-stone-600 dark:text-stone-300",
];

const THRESHOLD_CLASSES: Record<ThresholdColor, string> = {
	success: "text-emerald-600 dark:text-emerald-400",
	warning: "text-amber-600 dark:text-amber-400",
	error: "text-rose-600 dark:text-rose-400",
};

const THRESHOLD_BG: Record<ThresholdColor, string> = {
	success: "bg-emerald-500 dark:bg-emerald-400",
	warning: "bg-amber-500 dark:bg-amber-400",
	error: "bg-rose-500 dark:bg-rose-400",
};

const color = (i: number) => SERIES_CLASSES[i % SERIES_CLASSES.length];

/** SHIELD: legend options — the series legend below or beside a chart, or none. */
function WithLegend({ panel, names, children }: { panel: Panel; names: { key: string; name: string; index: number }[]; children: ReactNode }) {
	const placement = panel.options.legendPlacement ?? "bottom";
	if (placement === "hidden" || names.length < 2) return <div className="h-full min-h-0">{children}</div>;
	const list = (
		<ul className={`flex min-w-0 gap-x-3 gap-y-1 overflow-auto text-[11px] ${placement === "right" ? "max-w-[40%] flex-col" : "max-h-12 flex-wrap"}`}>
			{names.slice(0, 40).map((n) => (
				<li key={n.key} className="flex min-w-0 items-center gap-1.5">
					<span aria-hidden="true" className={`size-2 shrink-0 rounded-full bg-current ${color(n.index)}`} />
					<span className="truncate text-text-secondary" title={n.name}>
						{n.name}
					</span>
				</li>
			))}
		</ul>
	);
	return (
		<div className={`flex h-full min-h-0 gap-2 ${placement === "right" ? "flex-row" : "flex-col"}`}>
			<div className="min-h-0 min-w-0 flex-1">{children}</div>
			{list}
		</div>
	);
}
const MAX_CATEGORIES = 20;

const timeTick = (t: number, spanMs: number) =>
	spanMs > 2 * 86_400_000 ? new Date(t).toLocaleDateString([], { month: "short", day: "numeric" }) : new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

function TimeSeries({ data, series, panel }: { data: PanelData; series: NamedSeries[]; panel: Panel }) {
	const { unit, decimals, stacked } = panel.options;
	const points = useMemo(
		() =>
			data.times.map((t, k) => {
				const point: Record<string, number | null> = { t };
				series.forEach((s, i) => {
					const v = s.values[k];
					point[`s${i}`] = v !== null && Number.isFinite(v) ? v : null;
				});
				return point;
			}),
		[data.times, series]
	);
	const span = data.times.length ? data.times[data.times.length - 1] - data.times[0] : 0;
	const axes = (
		<>
			<CartesianGrid strokeDasharray="3 3" className="stroke-stone-200 dark:stroke-stone-800" />
			<XAxis dataKey="t" type="number" domain={["dataMin", "dataMax"]} scale="time" tickFormatter={(t: number) => timeTick(t, span)} tick={{ fontSize: 11 }} minTickGap={24} />
			<YAxis tick={{ fontSize: 11 }} width={60} tickFormatter={(v: number) => formatValue(v, unit, decimals)} />
			<Tooltip
				labelFormatter={(t: number) => new Date(t).toLocaleString()}
				formatter={(v: number, key: string) => [formatValue(v, unit, decimals), series[Number(String(key).slice(1))]?.name ?? key]}
				contentStyle={{ fontSize: 12 }}
			/>
		</>
	);
	const thresholdLines = panel.options.thresholds.map((t) => <ReferenceLine key={`${t.color}-${t.value}`} y={t.value} strokeDasharray="4 3" stroke="currentColor" className={THRESHOLD_CLASSES[t.color]} ifOverflow="extendDomain" />);
	return (
		<WithLegend panel={panel} names={series.map((s, index) => ({ key: s.key, name: s.name, index }))}>
		<ResponsiveContainer width="100%" height="100%">
			{stacked ? (
				/* noDrill: the panel header's "Open in Query" opens the query behind this chart, down to its series and values. */
				<AreaChart data={points} margin={{ top: 4, right: 8, bottom: 0, left: 0 }}>
					{axes}
					{thresholdLines}
					{series.map((s, i) => (
						<Area key={s.key} dataKey={`s${i}`} name={s.name} stackId="a" type="monotone" stroke="currentColor" fill="currentColor" fillOpacity={0.25} className={color(i)} isAnimationActive={false} connectNulls={false} />
					))}
				</AreaChart>
			) : (
				/* noDrill: the panel header's "Open in Query" opens the query behind this chart, down to its series and values. */
				<LineChart data={points} margin={{ top: 4, right: 8, bottom: 0, left: 0 }}>
					{axes}
					{thresholdLines}
					{series.map((s, i) => (
						<Line key={s.key} dataKey={`s${i}`} name={s.name} dot={false} stroke="currentColor" className={color(i)} strokeWidth={1.5} isAnimationActive={false} connectNulls={false} />
					))}
				</LineChart>
			)}
		</ResponsiveContainer>
		</WithLegend>
	);
}

type Reduced = { key: string; name: string; value: number | null; index: number };

function reduced(series: NamedSeries[], panel: Panel): Reduced[] {
	return series.map((s, index) => ({ key: s.key, name: s.name, value: reduceValues(s.values, panel.options.reduce), index }));
}

function Bars({ series, panel }: { series: NamedSeries[]; panel: Panel }) {
	const rows = reduced(series, panel)
		.filter((r) => r.value !== null)
		.sort((a, b) => (b.value ?? 0) - (a.value ?? 0))
		.slice(0, MAX_CATEGORIES);
	return (
		<ResponsiveContainer width="100%" height="100%">
			{/* noDrill: the panel header's "Open in Query" opens the query behind this chart, down to its series and values. */}
			<BarChart data={rows} layout="vertical" margin={{ top: 4, right: 16, bottom: 0, left: 0 }}>
				<CartesianGrid strokeDasharray="3 3" horizontal={false} className="stroke-stone-200 dark:stroke-stone-800" />
				<XAxis type="number" tick={{ fontSize: 11 }} tickFormatter={(v: number) => formatValue(v, panel.options.unit, panel.options.decimals)} />
				<YAxis type="category" dataKey="name" tick={{ fontSize: 11 }} width={110} />
				<Tooltip formatter={(v: number) => formatValue(v, panel.options.unit, panel.options.decimals)} contentStyle={{ fontSize: 12 }} />
				<Bar dataKey="value" isAnimationActive={false} radius={[0, 3, 3, 0]}>
					{rows.map((r, i) => (
						<Cell key={r.key} fill="currentColor" className={color(i)} />
					))}
				</Bar>
			</BarChart>
		</ResponsiveContainer>
	);
}

function Sparkline({ values, className }: { values: (number | null)[]; className: string }) {
	const points = values.map((v, i) => ({ i, v: v !== null && Number.isFinite(v) ? v : null }));
	return (
		<ResponsiveContainer width="100%" height="100%">
			{/* noDrill: the panel header's "Open in Query" opens the query behind this chart, down to its series and values. */}
			<AreaChart data={points} margin={{ top: 2, right: 0, bottom: 0, left: 0 }}>
				<Area dataKey="v" type="monotone" stroke="currentColor" fill="currentColor" fillOpacity={0.15} strokeWidth={1.5} className={className} isAnimationActive={false} connectNulls />
			</AreaChart>
		</ResponsiveContainer>
	);
}

function Stats({ series, panel }: { series: NamedSeries[]; panel: Panel }) {
	const items = reduced(series, panel).slice(0, 6);
	return (
		<div className={`grid h-full gap-3 ${items.length > 1 ? "grid-cols-2" : "grid-cols-1"}`}>
			{items.map((r) => {
				const shown = displayValue(r.value, panel.options);
				const tone = shown.color;
				const cls = tone ? THRESHOLD_CLASSES[tone] : "text-text-primary";
				return (
					<div key={r.key} className="flex min-h-0 flex-col justify-between">
						{items.length > 1 || series.length > 1 ? <p className="truncate text-xs text-tertiary">{r.name}</p> : null}
						<p className={`text-3xl font-semibold tabular-nums ${cls}`}>{shown.text}</p>
						<div className="h-10 min-h-0 w-full">
							<Sparkline values={series[r.index].values} className={tone ? THRESHOLD_CLASSES[tone] : color(r.index)} />
						</div>
					</div>
				);
			})}
		</div>
	);
}

function Gauge({ series, panel }: { series: NamedSeries[]; panel: Panel }) {
	const m = getMessage();
	const value = reduceValues(series[0]?.values ?? [], panel.options.reduce);
	const min = panel.options.min ?? 0;
	const max = panel.options.max ?? (panel.options.unit === "percent" ? 100 : Math.max(1, (value ?? 0) * 1.25));
	const ratio = value === null ? 0 : Math.max(0, Math.min(1, (value - min) / (max - min || 1)));
	const shown = displayValue(value, panel.options);
	const tone = shown.color;
	const angle = Math.PI * (1 - ratio);
	const x = 50 + 40 * Math.cos(angle);
	const y = 50 - 40 * Math.sin(angle);
	const label = shown.text;
	return (
		<div className="flex h-full flex-col items-center justify-center">
			<svg viewBox="0 0 100 58" className="h-full max-h-48 w-full" role="img" aria-label={m.QD_GAUGE_LABEL(label, formatValue(min, panel.options.unit), formatValue(max, panel.options.unit))}>
				<path d="M 10 50 A 40 40 0 0 1 90 50" fill="none" strokeWidth="9" strokeLinecap="round" className="stroke-stone-200 dark:stroke-stone-800" />
				{ratio > 0 ? <path d={`M 10 50 A 40 40 0 0 1 ${x.toFixed(2)} ${y.toFixed(2)}`} fill="none" stroke="currentColor" strokeWidth="9" strokeLinecap="round" className={tone ? THRESHOLD_CLASSES[tone] : color(0)} /> : null}
				<text x="50" y="47" textAnchor="middle" className="fill-current text-text-primary" fontSize="12" fontWeight="600">
					{label}
				</text>
			</svg>
			<div className="flex w-full max-w-48 justify-between text-[11px] text-tertiary tabular-nums">
				<span>{formatValue(min, panel.options.unit)}</span>
				<span>{formatValue(max, panel.options.unit)}</span>
			</div>
		</div>
	);
}

function PieView({ series, panel }: { series: NamedSeries[]; panel: Panel }) {
	const rows = reduced(series, panel)
		.filter((r) => r.value !== null && (r.value as number) > 0)
		.sort((a, b) => (b.value ?? 0) - (a.value ?? 0))
		.slice(0, MAX_CATEGORIES);
	const total = rows.reduce((a, r) => a + (r.value ?? 0), 0);
	return (
		<div className="flex h-full min-h-0 gap-3">
			<div className="h-full min-w-0 flex-1">
				<ResponsiveContainer width="100%" height="100%">
					{/* noDrill: the panel header's "Open in Query" opens the query behind this chart, down to its series and values. */}
					<PieChart>
						<Pie data={rows} dataKey="value" nameKey="name" innerRadius="55%" outerRadius="90%" isAnimationActive={false} stroke="none">
							{rows.map((r, i) => (
								<Cell key={r.key} fill="currentColor" className={color(i)} />
							))}
						</Pie>
						<Tooltip formatter={(v: number) => formatValue(v, panel.options.unit, panel.options.decimals)} contentStyle={{ fontSize: 12 }} />
					</PieChart>
				</ResponsiveContainer>
			</div>
			<ul className={`max-w-[45%] min-w-0 flex-col gap-1 overflow-y-auto text-xs ${panel.options.legendPlacement === "hidden" ? "hidden" : "flex"}`}>
				{rows.map((r, i) => (
					<li key={r.key} className="flex items-center gap-2">
						<span aria-hidden="true" className={`size-2 shrink-0 rounded-full bg-current ${color(i)}`} />
						<span className="truncate text-text-secondary">{r.name}</span>
						<span className="ml-auto text-tertiary tabular-nums">{total ? `${(((r.value ?? 0) / total) * 100).toFixed(0)}%` : ""}</span>
					</li>
				))}
			</ul>
		</div>
	);
}

function TableView({ series, panel }: { series: NamedSeries[]; panel: Panel }) {
	const m = getMessage();
	const fmt = (v: number | null) => displayValue(v, panel.options).text;
	return (
		<Table aria-label={panel.title || m.QD_PANEL_UNTITLED} size="sm">
			<Table.Header>
				<Table.Head id="series" label={m.QE_COL_SERIES} isRowHeader className="px-3" />
				<Table.Head id="last" label={m.QE_COL_LAST} className="px-3 text-right [&>div]:justify-end" />
				<Table.Head id="min" label={m.QE_COL_MIN} className="px-3 text-right [&>div]:justify-end" />
				<Table.Head id="max" label={m.QE_COL_MAX} className="px-3 text-right [&>div]:justify-end" />
				<Table.Head id="avg" label={m.QE_COL_AVG} className="px-3 text-right [&>div]:justify-end" />
			</Table.Header>
			<Table.Body>
				{series.map((s) => (
					<Table.Row key={s.key} id={s.key}>
						<Table.Cell className="px-3 py-1.5 font-mono text-xs break-all">{s.name}</Table.Cell>
						<Table.Cell className="px-3 py-1.5 text-right text-xs tabular-nums">{fmt(reduceValues(s.values, "last"))}</Table.Cell>
						<Table.Cell className="px-3 py-1.5 text-right text-xs tabular-nums">{fmt(reduceValues(s.values, "min"))}</Table.Cell>
						<Table.Cell className="px-3 py-1.5 text-right text-xs tabular-nums">{fmt(reduceValues(s.values, "max"))}</Table.Cell>
						<Table.Cell className="px-3 py-1.5 text-right text-xs tabular-nums">{fmt(reduceValues(s.values, "avg"))}</Table.Cell>
					</Table.Row>
				))}
			</Table.Body>
		</Table>
	);
}

const MAX_HEAT_COLUMNS = 120;

function Heatmap({ data, series, panel }: { data: PanelData; series: NamedSeries[]; panel: Panel }) {
	const m = getMessage();
	const rows = heatmapRows(series).slice(0, 40);
	// Columns: the answer's points, merged in groups when there are many.
	const group = Math.max(1, Math.ceil(data.times.length / MAX_HEAT_COLUMNS));
	const columns = Math.ceil(data.times.length / group);
	const cells = rows.map((s) =>
		Array.from({ length: columns }, (_, c) => {
			const slice = s.values.slice(c * group, (c + 1) * group).filter((v): v is number => v !== null && Number.isFinite(v));
			return slice.length ? slice.reduce((a, b) => a + b, 0) : null;
		})
	);
	const max = Math.max(0, ...cells.flat().map((v) => v ?? 0));
	return (
		<div className="flex h-full min-h-0 flex-col gap-1" role="img" aria-label={m.QD_HEATMAP_LABEL(rows.length, columns)}>
			<div className="grid min-h-0 flex-1 gap-px" style={{ gridTemplateRows: `repeat(${rows.length}, minmax(0, 1fr))` }}>
				{rows.map((s, r) => (
					<div key={s.key} className="grid min-h-0 grid-cols-[6rem_1fr] items-stretch gap-2">
						<span className="truncate text-[11px] leading-none text-tertiary" title={s.name}>
							{s.name}
						</span>
						<div className="grid min-h-0 gap-px" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
							{cells[r].map((v, c) => (
								<div
									key={c}
									className="rounded-[1px] bg-brand-600 dark:bg-brand-400"
									style={{ opacity: v === null || !max ? 0.04 : 0.1 + 0.9 * (v / max) }}
									title={`${new Date(data.times[c * group]).toLocaleString()} · ${formatValue(v, panel.options.unit, panel.options.decimals)}`}
								/>
							))}
						</div>
					</div>
				))}
			</div>
		</div>
	);
}

// ── SHIELD: more panel types ───────────────────────────────────────────────

/** Bar gauge: one horizontal bar per series against the panel's max (or the largest), colored by thresholds and mappings. */
function BarGauge({ series, panel }: { series: NamedSeries[]; panel: Panel }) {
	const m = getMessage();
	const rows = rankSeries(series, panel.options.reduce, panel.options.limit ?? MAX_CATEGORIES);
	const min = panel.options.min ?? 0;
	const max = panel.options.max ?? Math.max(min + 1, ...rows.map((r) => r.value));
	return (
		<ul className="flex h-full flex-col justify-center gap-2 overflow-y-auto" aria-label={panel.title || m.QD_PANEL_UNTITLED}>
			{rows.map((r) => {
				const shown = displayValue(r.value, panel.options);
				const ratio = Math.max(0, Math.min(1, (r.value - min) / (max - min || 1)));
				return (
					<li key={r.key} className="grid grid-cols-[minmax(0,8rem)_1fr_auto] items-center gap-2 text-xs">
						<span className="truncate text-text-secondary" title={r.name}>
							{r.name}
						</span>
						<span className="h-4 overflow-hidden rounded-sm bg-bg-secondary" role="meter" aria-valuemin={min} aria-valuemax={max} aria-valuenow={r.value} aria-label={r.name}>
							<span className={`block h-full rounded-sm ${shown.color ? THRESHOLD_BG[shown.color] : `bg-current ${color(r.index)}`}`} style={{ width: `${ratio * 100}%` }} />
						</span>
						<span className={`font-medium tabular-nums ${shown.color ? THRESHOLD_CLASSES[shown.color] : "text-text-primary"}`}>{shown.text}</span>
					</li>
				);
			})}
		</ul>
	);
}

/** Top list: the series ranked by their reduced value, largest first. */
function TopList({ series, panel }: { series: NamedSeries[]; panel: Panel }) {
	const rows = rankSeries(series, panel.options.reduce, panel.options.limit ?? 10);
	const top = Math.max(...rows.map((r) => Math.abs(r.value)), 1);
	return (
		<ol className="flex h-full flex-col gap-1 overflow-y-auto text-xs">
			{rows.map((r, i) => {
				const shown = displayValue(r.value, panel.options);
				return (
					<li key={r.key} className="relative flex items-center gap-2 rounded-md px-2 py-1">
						<span aria-hidden="true" className="absolute inset-y-0 left-0 rounded-md bg-brand-50 dark:bg-brand-950/40" style={{ width: `${(Math.abs(r.value) / top) * 100}%` }} />
						<span className="relative w-5 shrink-0 text-tertiary tabular-nums">{i + 1}</span>
						<span className="relative min-w-0 flex-1 truncate font-mono text-text-secondary" title={r.name}>
							{r.name}
						</span>
						<span className={`relative font-medium tabular-nums ${shown.color ? THRESHOLD_CLASSES[shown.color] : "text-text-primary"}`}>{shown.text}</span>
					</li>
				);
			})}
		</ol>
	);
}

/** Histogram: Prometheus buckets as they are, or every point counted into equal bins. */
function Histogram({ series, panel }: { series: NamedSeries[]; panel: Panel }) {
	const m = getMessage();
	const bins = histogramBins(series, panel.options.buckets ?? 20, panel.options.reduce).map((b) => ({
		...b,
		label: b.label || `${formatValue(b.from, panel.options.unit, panel.options.decimals)}–${formatValue(b.to, panel.options.unit, panel.options.decimals)}`,
	}));
	if (!bins.length) return <p className="flex h-full items-center justify-center text-sm text-tertiary">{m.QD_NO_DATA}</p>;
	return (
		<ResponsiveContainer width="100%" height="100%">
			{/* noDrill: the panel header's "Open in Query" opens the query behind this chart, down to its series and values. */}
			<BarChart data={bins} margin={{ top: 4, right: 8, bottom: 0, left: 0 }}>
				<CartesianGrid strokeDasharray="3 3" vertical={false} className="stroke-stone-200 dark:stroke-stone-800" />
				<XAxis dataKey="label" tick={{ fontSize: 10 }} interval="preserveStartEnd" minTickGap={16} />
				<YAxis tick={{ fontSize: 11 }} width={44} allowDecimals={false} />
				<Tooltip formatter={(v: number) => [v.toLocaleString("en-US"), m.QD_HISTOGRAM_COUNT]} contentStyle={{ fontSize: 12 }} />
				<Bar dataKey="count" isAnimationActive={false} fill="currentColor" className={color(0)} radius={[3, 3, 0, 0]} />
			</BarChart>
		</ResponsiveContainer>
	);
}

/** State timeline: one row per series, runs of the same state (mapping or threshold) as colored segments. */
function StateTimeline({ data, series, panel }: { data: PanelData; series: NamedSeries[]; panel: Panel }) {
	const m = getMessage();
	const rows = series.slice(0, 20);
	const t0 = data.times[0] ?? 0;
	const t1 = data.times.length ? data.times[data.times.length - 1] + (data.times.length > 1 ? data.times[1] - data.times[0] : 1) : 1;
	const span = Math.max(1, t1 - t0);
	return (
		<div className="flex h-full min-h-0 flex-col justify-center gap-1.5 overflow-y-auto" role="img" aria-label={m.QD_STATE_LABEL(rows.length)}>
			{rows.map((s, r) => (
				<div key={s.key} className="grid min-h-5 grid-cols-[6rem_1fr] items-stretch gap-2">
					<span className="truncate self-center text-[11px] text-tertiary" title={s.name}>
						{s.name}
					</span>
					<div className="relative h-5 overflow-hidden rounded-sm bg-bg-secondary">
						{stateSegments(data.times, s.values, panel.options).map((seg, i) => (
							<span
								key={i}
								className={`absolute inset-y-0 truncate border-r border-bg-primary px-1 text-[10px] leading-5 text-white ${seg.color ? THRESHOLD_BG[seg.color] : seg.value === null ? "" : `bg-current ${color(r)}`}`}
								style={{ left: `${((seg.start - t0) / span) * 100}%`, width: `${((seg.end - seg.start) / span) * 100}%` }}
								title={`${new Date(seg.start).toLocaleString()} – ${new Date(seg.end).toLocaleString()}: ${seg.text}`}
							>
								{seg.text}
							</span>
						))}
					</div>
				</div>
			))}
		</div>
	);
}

/** Scatter: the first series against the second, one point per time. */
function ScatterView({ data, series, panel }: { data: PanelData; series: NamedSeries[]; panel: Panel }) {
	const m = getMessage();
	const points = useMemo(() => scatterPoints(series, data.times), [series, data.times]);
	if (series.length < 2) return <p className="flex h-full items-center justify-center px-4 text-center text-sm text-tertiary">{m.QD_SCATTER_NEEDS_TWO}</p>;
	const { unit, decimals } = panel.options;
	return (
		<WithLegend panel={panel} names={series.slice(0, 2).map((s, index) => ({ key: s.key, name: `${index ? "Y" : "X"}: ${s.name}`, index }))}>
			<ResponsiveContainer width="100%" height="100%">
				{/* noDrill: the panel header's "Open in Query" opens the query behind this chart, down to its series and values. */}
				<ScatterChart margin={{ top: 4, right: 8, bottom: 0, left: 0 }}>
					<CartesianGrid strokeDasharray="3 3" className="stroke-stone-200 dark:stroke-stone-800" />
					<XAxis type="number" dataKey="x" name={series[0].name} tick={{ fontSize: 11 }} tickFormatter={(v: number) => formatValue(v, unit, decimals)} />
					<YAxis type="number" dataKey="y" name={series[1].name} tick={{ fontSize: 11 }} width={60} tickFormatter={(v: number) => formatValue(v, unit, decimals)} />
					<Tooltip formatter={(v: number) => formatValue(v, unit, decimals)} contentStyle={{ fontSize: 12 }} />
					<Scatter data={points} fill="currentColor" className={color(0)} isAnimationActive={false} />
				</ScatterChart>
			</ResponsiveContainer>
		</WithLegend>
	);
}

/** A panel's visualization of a ready answer. */
export default function PanelViz({ panel, data }: { panel: Panel; data: PanelData }) {
	const m = getMessage();
	const series = useMemo(() => seriesOf(data, panel.options.legend), [data, panel.options.legend]);
	if (!series.length || series.every((s) => s.values.every((v) => v === null))) {
		return <p className="flex h-full items-center justify-center text-sm text-tertiary">{m.QD_NO_DATA}</p>;
	}
	switch (panel.viz) {
		case "timeseries":
			return <TimeSeries data={data} series={series} panel={panel} />;
		case "bar":
			return <Bars series={series} panel={panel} />;
		case "stat":
			return <Stats series={series} panel={panel} />;
		case "gauge":
			return <Gauge series={series} panel={panel} />;
		case "pie":
			return <PieView series={series} panel={panel} />;
		case "heatmap":
			return <Heatmap data={data} series={series} panel={panel} />;
		case "bargauge":
			return <BarGauge series={series} panel={panel} />;
		case "toplist":
			return <TopList series={series} panel={panel} />;
		case "histogram":
			return <Histogram series={series} panel={panel} />;
		case "state":
			return <StateTimeline data={data} series={series} panel={panel} />;
		case "scatter":
			return <ScatterView data={data} series={series} panel={panel} />;
		default:
			return (
				<div className="h-full overflow-auto">
					<TableView series={series} panel={panel} />
				</div>
			);
	}
}
