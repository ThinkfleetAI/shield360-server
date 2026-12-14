"use client";

import {
	Bar,
	BarChart,
	CartesianGrid,
	ResponsiveContainer,
	Tooltip,
	XAxis,
	YAxis,
} from "recharts";
import type { ReactNode } from "react";
import { ObservabilitySignalConfig } from "./registry";
import getMessage from "@/constants/messages";

const m = getMessage();

type SummaryData = {
	bucket?: string;
	total?: number;
	peak?: number;
	buckets?: Array<Record<string, any>>;
	freshness?: "live" | "sampled" | "accelerated";
};

function formatBucket(bucket?: string) {
	if (!bucket) return m.OBSERVABILITY_AUTO;
	return bucket.charAt(0).toUpperCase() + bucket.slice(1);
}

function freshnessLabel(freshness?: SummaryData["freshness"]) {
	if (freshness === "live") return m.OBSERVABILITY_FRESHNESS_LIVE;
	if (freshness === "accelerated") return m.OBSERVABILITY_FRESHNESS_ACCELERATED;
	if (freshness === "sampled") return m.OBSERVABILITY_FRESHNESS_SAMPLED;
	return null;
}

function chartColor(signal: ObservabilitySignalConfig["key"]) {
	if (signal === "exceptions") return "#e11d48";
	if (signal === "logs") return "#d97706";
	if (signal === "metrics") return "#059669";
	return "#0284c7";
}

/**
 * SHIELD: drill-down (E3) — the window one volume bar covers, from its label
 * ("2026/11/19" a day, "11/19 10:00" an hour this year, "2026/11" a month), in
 * the viewer's time. Null when the label is not one of those. Pure.
 */
export function bucketWindow(label: string, bucket: string | undefined, now = new Date()): { start: Date; end: Date } | null {
	const day = /^(\d{4})\/(\d{2})\/(\d{2})$/.exec(label);
	if (day) {
		const start = new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3]));
		return { start, end: new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1, 0, 0, 0, -1) };
	}
	const hour = /^(\d{2})\/(\d{2}) (\d{2}):00$/.exec(label);
	if (hour) {
		const start = new Date(now.getFullYear(), Number(hour[1]) - 1, Number(hour[2]), Number(hour[3]));
		if (start.getTime() > now.getTime() + 86_400_000) start.setFullYear(start.getFullYear() - 1);
		return { start, end: new Date(start.getTime() + 3_600_000 - 1) };
	}
	const month = bucket === "month" ? /^(\d{4})\/(\d{2})$/.exec(label) : null;
	if (month) {
		const start = new Date(Number(month[1]), Number(month[2]) - 1, 1);
		return { start, end: new Date(start.getFullYear(), start.getMonth() + 1, 1, 0, 0, 0, -1) };
	}
	return null;
}

export default function SignalSummary({
	config,
	data,
	isLoading,
	footer,
	onPickWindow,
}: {
	config: ObservabilitySignalConfig;
	data?: SummaryData;
	isLoading?: boolean;
	footer?: ReactNode;
	/** SHIELD: drill-down (E3) — a bar narrows the page's time range to its bucket. */
	onPickWindow?: (window: { start: Date; end: Date }) => void;
}) {
	const buckets = data?.buckets || [];
	const metricLabel =
		config.key === "traces"
			? m.OBSERVABILITY_TRACES
			: config.key === "spans"
				? m.OBSERVABILITY_SPANS
				: config.key === "metrics"
					? m.OBSERVABILITY_METRIC_POINTS
					: config.key === "logs"
						? m.OBSERVABILITY_LOG_EVENTS
						: config.key === "exceptions"
							? m.OBSERVABILITY_EXCEPTIONS
							: m.OBSERVABILITY_TRACES;
	const freshness = freshnessLabel(data?.freshness);

	return (
		<section className="rounded-md border border-stone-200 bg-stone-50/80 p-3 dark:border-stone-800 dark:bg-stone-900/40">
			<div className="min-w-0">
				<div className="mb-2 flex flex-wrap items-center justify-between gap-2">
					<div>
						<p className="text-xs uppercase tracking-wide text-stone-500 dark:text-stone-400">
							{formatBucket(data?.bucket)} volume
						</p>
						<h2 className="text-sm font-semibold text-stone-950 dark:text-stone-50">
							{metricLabel}
						</h2>
					</div>
					<div className="flex flex-wrap items-center gap-1.5">
						{freshness ? (
							<span className="rounded-full border border-stone-300 px-2 py-1 text-xs font-medium text-stone-600 dark:border-stone-700 dark:text-stone-300">
								{freshness}
							</span>
						) : null}
						<span className={`rounded-full border px-2 py-1 text-xs font-medium ${config.tone}`}>
							{isLoading ? m.OBSERVABILITY_LOADING : `${buckets.length} buckets`}
						</span>
					</div>
				</div>
				<div className="h-28 min-w-0">
					<ResponsiveContainer width="100%" height="100%">
						<BarChart
							data={buckets}
							margin={{ top: 2, right: 8, bottom: 0, left: -22 }}
							className={onPickWindow ? "cursor-pointer" : undefined}
							onClick={(state) => {
								const label = (state as { activeLabel?: string } | null)?.activeLabel;
								const window = label ? bucketWindow(String(label), data?.bucket) : null;
								if (window) onPickWindow?.(window);
							}}
						>
							<CartesianGrid strokeDasharray="3 3" vertical={false} className="stroke-stone-200 dark:stroke-stone-800" />
							<XAxis dataKey="label" tickLine={false} axisLine={false} className="text-[10px] fill-stone-500" />
							<YAxis tickLine={false} axisLine={false} className="text-[10px] fill-stone-500" />
							<Tooltip
								cursor={{ fill: "rgba(120, 113, 108, 0.12)" }}
								contentStyle={{
									borderRadius: 6,
									borderColor: "rgb(214 211 209)",
									fontSize: 12,
								}}
							/>
							<Bar dataKey="count" radius={[4, 4, 0, 0]} fill={chartColor(config.key)} />
						</BarChart>
					</ResponsiveContainer>
				</div>
			</div>
			{footer}
		</section>
	);
}
