"use client";

// SHIELD: problem investigation — one small metric chart: the series as a
// line, the baseline's expected range as a band, the threshold as a dashed
// line, and the moment it started (the root's start or the spike) marked.
// Inline SVG, no chart library; colors follow light and dark mode.

import type { Band, SeriesPoint } from "@/lib/problems/investigation-shared";

const W = 320;
const H = 80;
const PAD = 4;

export default function InvestigationChart({
	points,
	band,
	threshold,
	markAt,
	from,
	to,
	label,
}: {
	points: SeriesPoint[];
	band?: Band | null;
	threshold?: number | null;
	/** Epoch ms: the start of the degradation or the spike. */
	markAt?: number | null;
	from: number;
	to: number;
	/** The chart's accessible description (the metric and its before and after). */
	label: string;
}) {
	const span = Math.max(1, to - from);
	const values = points.map((p) => p.value).filter(Number.isFinite);
	const max = Math.max(1e-9, ...values, band?.high ?? 0, threshold ?? 0) * 1.08;
	const x = (at: number) => PAD + ((Math.min(Math.max(at, from), to) - from) / span) * (W - 2 * PAD);
	const y = (v: number) => H - PAD - (Math.max(0, v) / max) * (H - 2 * PAD);
	const line = points
		.filter((p) => Number.isFinite(p.value) && p.at >= from && p.at <= to)
		.map((p) => `${x(p.at).toFixed(1)},${y(p.value).toFixed(1)}`)
		.join(" ");
	return (
		<svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="h-20 w-full" role="img" aria-label={label}>
			<rect x={0} y={0} width={W} height={H} className="fill-stone-50 dark:fill-stone-900" />
			{band ? <rect x={PAD} y={y(band.high)} width={W - 2 * PAD} height={Math.max(1, y(band.low) - y(band.high))} className="fill-sky-100 dark:fill-sky-950" /> : null}
			{band ? <line x1={PAD} x2={W - PAD} y1={y(band.expected)} y2={y(band.expected)} className="stroke-sky-500 dark:stroke-sky-400" strokeWidth={1} strokeDasharray="3 3" /> : null}
			{threshold != null && Number.isFinite(threshold) ? (
				<line x1={PAD} x2={W - PAD} y1={y(threshold)} y2={y(threshold)} className="stroke-amber-500" strokeWidth={1} strokeDasharray="5 3" />
			) : null}
			{markAt != null && markAt >= from && markAt <= to ? <line x1={x(markAt)} x2={x(markAt)} y1={0} y2={H} className="stroke-rose-500" strokeWidth={1.5} strokeDasharray="2 2" /> : null}
			{line ? <polyline points={line} fill="none" className="stroke-stone-800 dark:stroke-stone-100" strokeWidth={1.5} vectorEffect="non-scaling-stroke" /> : null}
		</svg>
	);
}
