"use client";

/**
 * Costs → Cloud: the bill over time.
 *
 * Independent of the page's time filter: this month so far and where it is
 * heading, last month, the last 90 days, and whether spend is rising or
 * falling — with the 90 days drawn day by day, AI services stacked on the
 * rest, and a 7-day average to read the direction through daily noise.
 */

import { useMemo } from "react";
import { Bar, CartesianGrid, ComposedChart, Legend, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { ArrowDownRight, ArrowRight, ArrowUpRight } from "lucide-react";
import { Panel, ValueTile } from "@/components/(playground)/compliance/parts";
import getMessage from "@/constants/messages";
import type { CloudTrend } from "@/lib/platform/spend/cloud-read";

// Validated with the dataviz palette checker: emerald-600 with violet-600 on
// the light surface, emerald-600 with violet-500 on the dark one. The average
// line is neutral ink, not a third hue.
const COLOR_VARS =
	"[--cloud-other:#059669] [--cloud-ai:#7c3aed] [--cloud-avg:#57534e] dark:[--cloud-ai:#8b5cf6] dark:[--cloud-avg:#d6d3d1]";

function money(value: number, currency: string, precise = false): string {
	return value.toLocaleString(undefined, {
		style: "currency",
		currency,
		maximumFractionDigits: precise || Math.abs(value) < 100 ? 2 : 0,
	});
}

const monthName = (month: string) =>
	new Date(`${month}-01T00:00:00Z`).toLocaleString(undefined, { month: "long", timeZone: "UTC" });

const shortDay = (day: string) =>
	new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });

type Point = { day: string; other: number; ai: number; total: number; avg: number | null; partial: boolean };

/** Daily points with a trailing 7-day average over complete days. */
export function trendPoints(trend: CloudTrend): Point[] {
	return trend.days.map((d, i, all) => {
		const partial = d.day > trend.asOf;
		const window = all.slice(Math.max(0, i - 6), i + 1).filter((x) => x.day <= trend.asOf);
		const avg = !partial && window.length === 7 ? window.reduce((s, x) => s + x.amount, 0) / 7 : null;
		return {
			day: d.day,
			other: Math.max(0, Math.round((d.amount - d.aiAmount) * 100) / 100),
			ai: d.aiAmount,
			total: d.amount,
			avg: avg === null ? null : Math.round(avg * 100) / 100,
			partial,
		};
	});
}

function ChangeTile({ trend }: { trend: CloudTrend }) {
	const m = getMessage();
	const c = trend.currency;
	const pct = trend.change === null ? "" : `${Math.abs(trend.change * 100).toFixed(1)}%`;
	const { label, Icon, tone } =
		trend.direction === "up"
			? { label: m.CLOUD_TREND_UP(pct), Icon: ArrowUpRight, tone: "text-red-700 dark:text-red-300" }
			: trend.direction === "down"
				? { label: m.CLOUD_TREND_DOWN(pct), Icon: ArrowDownRight, tone: "text-emerald-700 dark:text-emerald-300" }
				: trend.direction === "flat"
					? { label: m.CLOUD_TREND_FLAT(`${trend.change! >= 0 ? "+" : "−"}${pct}`), Icon: ArrowRight, tone: "text-stone-700 dark:text-stone-200" }
					: { label: m.CLOUD_TREND_NONE, Icon: null, tone: "text-stone-500 dark:text-stone-400" };
	return (
		<div className="rounded-lg border border-stone-200 bg-white p-4 dark:border-stone-800 dark:bg-stone-900">
			<div className="text-xs font-medium text-stone-500 dark:text-stone-400">{m.CLOUD_TREND_CHANGE}</div>
			<div className={`mt-1 flex items-center gap-1 text-2xl font-semibold tabular-nums ${tone}`}>
				{Icon ? <Icon className="h-5 w-5" aria-hidden /> : null}
				<span>{label}</span>
			</div>
			{trend.change !== null ? (
				<div className="mt-1 text-xs text-stone-500 dark:text-stone-400">
					{m.CLOUD_TREND_CHANGE_HELP(money(trend.last30, c), money(trend.prior30, c))}
				</div>
			) : null}
		</div>
	);
}

function ChartTooltip({ active, payload, currency }: { active?: boolean; payload?: { payload: Point }[]; currency: string }) {
	const m = getMessage();
	const p = payload?.[0]?.payload;
	if (!active || !p) return null;
	const row = (label: string, value: string, swatch?: string) => (
		<div className="flex items-center justify-between gap-6">
			<span className="flex items-center gap-1.5 text-stone-600 dark:text-stone-300">
				{swatch ? <span className="inline-block h-2 w-2 rounded-xs" style={{ background: swatch }} /> : null}
				{label}
			</span>
			<span className="tabular-nums text-stone-900 dark:text-stone-100">{value}</span>
		</div>
	);
	return (
		<div className="min-w-48 rounded-md border border-stone-200 bg-white px-3 py-2 text-xs shadow-xs dark:border-stone-700 dark:bg-stone-900">
			<div className="mb-1 font-medium text-stone-900 dark:text-stone-100">{shortDay(p.day)}</div>
			{row(m.CLOUD_TREND_TOOLTIP_TOTAL, money(p.total, currency, true))}
			{row(m.CLOUD_TREND_SERIES_OTHER, money(p.other, currency, true), "var(--cloud-other)")}
			{row(m.CLOUD_TREND_SERIES_AI, money(p.ai, currency, true), "var(--cloud-ai)")}
			{p.avg !== null ? row(m.CLOUD_TREND_SERIES_AVG, money(p.avg, currency, true), "var(--cloud-avg)") : null}
			{p.partial ? <div className="mt-1 text-stone-500 dark:text-stone-400">{m.CLOUD_TREND_TODAY_NOTE}</div> : null}
		</div>
	);
}

export default function CloudTrendSection({ trend }: { trend: CloudTrend }) {
	const m = getMessage();
	const c = trend.currency;
	const points = useMemo(() => trendPoints(trend), [trend]);
	const hasAi = points.some((p) => p.ai > 0);

	return (
		<div className={`flex flex-col gap-4 ${COLOR_VARS}`}>
			<div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
				<ValueTile href="#cloud-trend-chart"
					label={m.CLOUD_TREND_MTD}
					value={money(trend.monthToDate.amount, c)}
					hint={
						trend.monthToDate.projected === null
							? m.CLOUD_TREND_MTD_NO_PACE
							: m.CLOUD_TREND_MTD_PACE(money(trend.monthToDate.projected, c))
					}
				/>
				<ValueTile href="#cloud-trend-chart"
					label={m.CLOUD_TREND_LAST_MONTH(monthName(trend.lastMonth.month))}
					value={money(trend.lastMonth.amount, c)}
					hint={m.CLOUD_TREND_LAST_MONTH_HELP}
				/>
				<ValueTile href="#cloud-trend-chart"
					label={m.CLOUD_TREND_RANGE_TOTAL(trend.rangeDays)}
					value={money(trend.totalRange, c)}
					hint={m.CLOUD_TREND_RANGE_HELP(shortDay(trend.asOf))}
				/>
				<ChangeTile trend={trend} />
			</div>

			<Panel id="cloud-trend-chart" title={m.CLOUD_TREND_CHART(trend.rangeDays)}>
				<div className="h-72 w-full text-stone-500 dark:text-stone-400">
					<ResponsiveContainer width="100%" height="100%">
						<ComposedChart
							data={points}
							margin={{ top: 8, right: 8, bottom: 0, left: 0 }}
							barCategoryGap={1}
							className="cursor-pointer"
							// SHIELD: drill-down — a day opens the by-day table below, where each provider's line is.
							onClick={() => document.getElementById("cloud-by-day")?.scrollIntoView({ behavior: "smooth", block: "start" })}
						>
							<CartesianGrid vertical={false} stroke="currentColor" strokeOpacity={0.15} />
							<XAxis
								dataKey="day"
								tickFormatter={shortDay}
								minTickGap={32}
								tickLine={false}
								axisLine={false}
								tick={{ fill: "currentColor", fontSize: 11 }}
							/>
							<YAxis
								tickFormatter={(v: number) => money(v, c)}
								width={64}
								tickLine={false}
								axisLine={false}
								tick={{ fill: "currentColor", fontSize: 11 }}
							/>
							<Tooltip content={<ChartTooltip currency={c} />} cursor={{ fill: "currentColor", fillOpacity: 0.08 }} />
							<Legend
								verticalAlign="top"
								align="left"
								height={28}
								iconType="square"
								iconSize={10}
								wrapperStyle={{ fontSize: 12 }}
								formatter={(value: string) => <span className="text-stone-600 dark:text-stone-300">{value}</span>}
							/>
							<Bar dataKey="other" name={m.CLOUD_TREND_SERIES_OTHER} stackId="bill" fill="var(--cloud-other)" isAnimationActive={false} />
							{hasAi ? (
								<Bar dataKey="ai" name={m.CLOUD_TREND_SERIES_AI} stackId="bill" fill="var(--cloud-ai)" radius={[2, 2, 0, 0]} isAnimationActive={false} />
							) : null}
							<Line
								dataKey="avg"
								name={m.CLOUD_TREND_SERIES_AVG}
								type="monotone"
								stroke="var(--cloud-avg)"
								strokeWidth={2}
								dot={false}
								connectNulls={false}
								isAnimationActive={false}
							/>
						</ComposedChart>
					</ResponsiveContainer>
				</div>
				<p className="mt-2 text-xs text-stone-500 dark:text-stone-400">{m.CLOUD_TREND_TODAY_NOTE}</p>
			</Panel>
		</div>
	);
}
