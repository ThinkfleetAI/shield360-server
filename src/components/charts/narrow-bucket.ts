"use client";

import { useCallback } from "react";
import { getUpdateFilter } from "@/selectors/filter";
import { useRootStore } from "@/store";

// SHIELD: drill-down (drill3) — a trend bar on a page read over the shared
// time range narrows that range to the bar's bucket. Bucket labels are the
// collector's ("2026/11/19" a day or week, "11/19 10:00" an hour this year,
// or an ISO time); the width is the gap to the next bucket (or the one
// before), so a weekly bar narrows to its week.

/** When a bucket label starts, in the viewer's time; null when it is not one of the known forms. Pure. */
export function labelStart(label: string, now = new Date()): Date | null {
	const day = /^(\d{4})[/-](\d{2})[/-](\d{2})$/.exec(label);
	if (day) return new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3]));
	const hour = /^(\d{2})\/(\d{2}) (\d{2}):00$/.exec(label);
	if (hour) {
		const start = new Date(now.getFullYear(), Number(hour[1]) - 1, Number(hour[2]), Number(hour[3]));
		if (start.getTime() > now.getTime() + 86_400_000) start.setFullYear(start.getFullYear() - 1);
		return start;
	}
	if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(label)) {
		const t = Date.parse(label.includes("T") ? label : label.replace(" ", "T"));
		return Number.isFinite(t) ? new Date(t) : null;
	}
	return null;
}

/** The window one bucket covers, from the labels around it. Pure. */
export function bucketWindowOf(labels: string[], label: string, now = new Date()): { start: Date; end: Date } | null {
	const i = labels.indexOf(label);
	const start = labelStart(label, now);
	if (i < 0 || !start) return null;
	const next = labels[i + 1] ? labelStart(labels[i + 1], now) : null;
	const prev = labels[i - 1] ? labelStart(labels[i - 1], now) : null;
	const width = next && next > start ? next.getTime() - start.getTime() : prev && prev < start ? start.getTime() - prev.getTime() : 86_400_000;
	return { start, end: new Date(start.getTime() + width - 1) };
}

/** Recharts onClick handlers that narrow the shared time range to the clicked bucket: `narrow(labels)` for a chart whose buckets are `labels`. */
export function useNarrowToBucket(): (labels: string[]) => (state: unknown) => void {
	const updateFilter = useRootStore(getUpdateFilter);
	return useCallback(
		(labels: string[]) => (state: unknown) => {
			const label = (state as { activeLabel?: string | number } | null)?.activeLabel;
			const window = label === undefined || label === null ? null : bucketWindowOf(labels, String(label));
			if (window) updateFilter("timeLimit.type", "CUSTOM", { start: window.start, end: window.end });
		},
		[updateFilter]
	);
}
