"use client";

// SHIELD: log explorer — log volume over the window, stacked by level, so a
// burst of errors stands out against the usual info lines.

import { useMemo } from "react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import ChartFrame, { type ChartState } from "@/components/charts/chart-frame";
import getMessage from "@/constants/messages";
import { LOG_SEVERITY_LEVELS, type LogSeverityLevel } from "@/lib/platform/logs/severity";

export type LevelBucket = { label: string; level: string; count: number };

// Lowest first, so errors sit on top of each bar.
const LEVEL_COLORS: Record<LogSeverityLevel, string> = {
	trace: "#d6d3d1",
	debug: "#a8a29e",
	info: "#38bdf8",
	warn: "#f59e0b",
	error: "#f43f5e",
	fatal: "#9f1239",
};

export function pivotLevels(rows: LevelBucket[]): { label: string; counts: Record<string, number>; total: number }[] {
	const byLabel = new Map<string, Record<string, number>>();
	for (const row of rows) {
		const counts = byLabel.get(row.label) || {};
		counts[row.level] = (counts[row.level] || 0) + row.count;
		byLabel.set(row.label, counts);
	}
	return Array.from(byLabel, ([label, counts]) => ({ label, counts, total: Object.values(counts).reduce((n, c) => n + c, 0) }));
}

import { useNarrowToBucket } from "@/components/charts/narrow-bucket";

export default function LogVolumeChart({
	rows,
	state,
	error,
	onRetry,
	period,
	scope,
}: {
	rows: LevelBucket[];
	state: ChartState;
	error?: string | null;
	onRetry?: () => void;
	period: string;
	scope: string;
}) {
	// SHIELD: drill-down (drill3) — a bar narrows the explorer's time range to its bucket.
	const narrowToBucket = useNarrowToBucket();
	const m = getMessage();
	const pivot = useMemo(() => pivotLevels(rows), [rows]);
	const levels = useMemo(() => LOG_SEVERITY_LEVELS.filter((level) => pivot.some((b) => b.counts[level])), [pivot]);
	const data = pivot.map((b) => ({ label: b.label, ...b.counts }));
	const effective: ChartState = state === "ready" && !pivot.length ? "empty" : state;

	return (
		<ChartFrame
			title={m.LOG_EXPLORER_VOLUME_TITLE}
			measure={m.LOG_EXPLORER_VOLUME_MEASURE}
			period={period}
			scope={scope}
			state={effective}
			error={error}
			onRetry={onRetry}
			empty={m.LOG_EXPLORER_VOLUME_EMPTY}
			table={
				<div className="max-h-48 overflow-auto">
					<table className="w-full text-xs">
						<thead>
							<tr className="text-left text-stone-500 dark:text-stone-400">
								<th className="py-1 pr-2 font-medium">{m.OBSERVABILITY_TIME}</th>
								{levels.map((level) => (
									<th key={level} className="py-1 pr-2 text-right font-medium capitalize">
										{level}
									</th>
								))}
							</tr>
						</thead>
						<tbody>
							{pivot.map((b) => (
								<tr key={b.label} className="border-t border-stone-100 dark:border-stone-800">
									<td className="py-1 pr-2 font-mono">{b.label}</td>
									{levels.map((level) => (
										<td key={level} className="py-1 pr-2 text-right tabular-nums">
											{b.counts[level] || 0}
										</td>
									))}
								</tr>
							))}
						</tbody>
					</table>
				</div>
			}
		>
			<div className="h-28 w-full">
				<ResponsiveContainer width="100%" height="100%">
					<BarChart data={data} margin={{ top: 4, right: 4, bottom: 0, left: -16 }} barCategoryGap={1} className="cursor-pointer" onClick={narrowToBucket(data.map((b) => String(b.label)))}>
						<CartesianGrid vertical={false} strokeDasharray="3 3" className="stroke-stone-200 dark:stroke-stone-800" />
						<XAxis dataKey="label" tick={{ fontSize: 10 }} tickLine={false} axisLine={false} minTickGap={24} />
						<YAxis tick={{ fontSize: 10 }} tickLine={false} axisLine={false} allowDecimals={false} width={40} />
						<Tooltip cursor={{ fillOpacity: 0.08 }} contentStyle={{ fontSize: 12 }} />
						{levels.map((level) => (
							<Bar key={level} dataKey={level} stackId="levels" fill={LEVEL_COLORS[level]} isAnimationActive={false} />
						))}
					</BarChart>
				</ResponsiveContainer>
			</div>
		</ChartFrame>
	);
}
