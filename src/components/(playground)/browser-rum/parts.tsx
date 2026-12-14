"use client";

import getMessage from "@/constants/messages";
import type { VitalName, VitalRating, VitalSummary } from "@/lib/platform/browser-rum/shared";

// SHIELD: browser monitoring (RUM) — pieces the Browser tab and the page
// detail share: vital values, rating badges and the good / needs work / poor bar.

export const RATING_TONE: Record<VitalRating, string> = {
	good: "bg-emerald-50 text-emerald-800 ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-900",
	"needs-improvement": "bg-amber-50 text-amber-800 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:ring-amber-900",
	poor: "bg-red-50 text-red-800 ring-red-200 dark:bg-red-950/40 dark:text-red-300 dark:ring-red-900",
};

export function formatVital(name: VitalName, value: number | null): string {
	if (value === null) return "—";
	if (name === "CLS") return value.toLocaleString("en-US", { maximumFractionDigits: 3 });
	return value >= 1000 ? `${(value / 1000).toLocaleString("en-US", { maximumFractionDigits: 2 })} s` : `${Math.round(value)} ms`;
}

export function formatMs(value: number | null): string {
	if (value === null) return "—";
	return value >= 1000 ? `${(value / 1000).toLocaleString("en-US", { maximumFractionDigits: 2 })} s` : `${Math.round(value)} ms`;
}

export function RatingBadge({ rating }: { rating: VitalRating | null }) {
	const m = getMessage();
	if (!rating) return <span className="text-xs text-stone-500 dark:text-stone-400">{m.BROWSER_NO_SAMPLES}</span>;
	return <span className={`inline-flex shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${RATING_TONE[rating]}`}>{m.BROWSER_RATING_LABELS[rating]}</span>;
}

/** The share of samples rated good, needs work and poor. */
export function RatingBar({ vital }: { vital: VitalSummary }) {
	const m = getMessage();
	const total = vital.good + vital.needsImprovement + vital.poor;
	if (!total) return null;
	const pct = (n: number) => `${(n / total) * 100}%`;
	return (
		<div className="flex h-1.5 w-full overflow-hidden rounded-full bg-stone-100 dark:bg-stone-800" role="img" aria-label={m.BROWSER_RATING_SPLIT(vital.good, vital.needsImprovement, vital.poor)}>
			<span className="bg-emerald-500" style={{ width: pct(vital.good) }} />
			<span className="bg-amber-500" style={{ width: pct(vital.needsImprovement) }} />
			<span className="bg-red-500" style={{ width: pct(vital.poor) }} />
		</div>
	);
}

export function VitalTile({ vital, onOpen, active }: { vital: VitalSummary; onOpen?: () => void; active?: boolean }) {
	const m = getMessage();
	const body = (
		<>
			<span className="flex items-center justify-between gap-2">
				<span className="text-xs font-medium text-stone-500 dark:text-stone-400" title={m.BROWSER_VITAL_HELP[vital.name]}>
					{m.BROWSER_VITAL_LABELS[vital.name]}
				</span>
				<RatingBadge rating={vital.rating} />
			</span>
			<span className="text-lg font-semibold text-stone-900 dark:text-stone-100">{formatVital(vital.name, vital.p75)}</span>
			<span className="text-[11px] text-stone-500 dark:text-stone-400">{m.BROWSER_P75_SAMPLES(vital.samples)}</span>
			<RatingBar vital={vital} />
		</>
	);
	const cls = `flex min-w-0 flex-col gap-1 rounded-lg border bg-white p-3 text-left dark:bg-stone-900 ${active ? "border-primary" : "border-stone-200 dark:border-stone-800"}`;
	return onOpen ? (
		<button type="button" className={`${cls} hover:bg-stone-50 dark:hover:bg-stone-800/60`} onClick={onOpen}>
			{body}
		</button>
	) : (
		<div className={cls}>{body}</div>
	);
}
