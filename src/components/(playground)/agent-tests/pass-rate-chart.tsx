"use client";

import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import getMessage from "@/constants/messages";
import type { Summary } from "./api";

// Pass rate of every finished run, oldest to newest. One line per project:
// each point is a run of whichever suite finished then, labelled in the tooltip.

export default function PassRateChart({ series }: { series: Summary["series"] }) {
	const m = getMessage();
	if (!series.length) {
		return <p className="text-sm text-stone-500 dark:text-stone-400">{m.AGENT_TESTS_CHART_EMPTY}</p>;
	}
	const points = series.map((point) => ({
		at: new Date(point.at).toLocaleDateString(),
		rate: Math.round(point.passRate * 1000) / 10,
		suite: point.suiteName,
		regressions: point.regressions,
	}));
	return (
		<div className="h-48 w-full">
			<ResponsiveContainer width="100%" height="100%">
				{/* noDrill: a pass rate per run over time; each run is listed with its results below the chart. */}
				<LineChart data={points} margin={{ top: 8, right: 12, bottom: 0, left: -12 }}>
					<CartesianGrid strokeDasharray="3 3" className="stroke-stone-200 dark:stroke-stone-800" />
					<XAxis dataKey="at" tick={{ fontSize: 11 }} className="text-stone-500" />
					<YAxis domain={[0, 100]} tick={{ fontSize: 11 }} unit="%" className="text-stone-500" />
					<Tooltip
						formatter={(value: number) => [`${value}%`, m.AGENT_TESTS_PASS_RATE]}
						labelFormatter={(label, payload) => {
							const item = payload?.[0]?.payload as { suite?: string; regressions?: number } | undefined;
							return `${label} · ${item?.suite || ""}${item?.regressions ? ` · ${m.AGENT_TESTS_REGRESSIONS(item.regressions)}` : ""}`;
						}}
					/>
					<Line type="monotone" dataKey="rate" stroke="#0ea5e9" strokeWidth={2} dot={{ r: 2 }} isAnimationActive={false} />
				</LineChart>
			</ResponsiveContainer>
		</div>
	);
}
