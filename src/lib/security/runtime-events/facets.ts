import { RECENT_WINDOW_MS, type FacetValueCount } from "@/lib/ui/facets";
import type { EdgeInsights, RuntimeBucket, RuntimeSummary } from "./shared";

// SHIELD: faceted lists — the Edge events facets, from the aggregates the
// events answer already carries over the whole window (summary by decision,
// insights by category and route, the time series), so the counts cover
// every event and not only the newest rows the list holds, with no read of
// their own. Pure.

export type EdgeFacetCounts = {
	total: number;
	decision: FacetValueCount[];
	/** Absent when the summary panels could not be read. */
	category: FacetValueCount[] | null;
	app: FacetValueCount[] | null;
	/** Events in the last 24 hours (recentCount); null when it cannot be told from the answer. */
	recent: number | null;
};

const bucketMs = (at: string) => Date.parse(at.includes("T") ? at : `${at.replace(" ", "T")}Z`);
const byCount = (a: FacetValueCount, b: FacetValueCount) => b.count - a.count || a.value.localeCompare(b.value);

/** Events per app, summed over its routes (the insights' busiest routes; a route with no app counts under none). */
export function appCounts(routes: EdgeInsights["routes"]): FacetValueCount[] {
	const map = new Map<string, number>();
	for (const r of routes) if (r.app) map.set(r.app, (map.get(r.app) ?? 0) + r.count);
	return Array.from(map.entries())
		.map(([value, count]) => ({ value, count }))
		.sort(byCount);
}

/**
 * Events in the last 24 hours before `now`: every event when the window is
 * no longer than that; else the buckets that start within it, when buckets
 * are 5 minutes or finer. null otherwise: with coarser buckets the edge would
 * be a guess (the page offers the 24-hour window instead).
 */
export function recentCount(series: RuntimeBucket[], stepSeconds: number, now: Date, windowMs: number, total: number): number | null {
	if (windowMs <= RECENT_WINDOW_MS) return total;
	if (!(stepSeconds > 0) || stepSeconds > 300) return null;
	const from = now.getTime() - RECENT_WINDOW_MS;
	let n = 0;
	for (const b of series) {
		const t = bucketMs(b.at);
		if (Number.isFinite(t) && t >= from && t <= now.getTime()) n += b.count;
	}
	return n;
}

export function edgeFacetCounts(answer: { summary: RuntimeSummary; series: RuntimeBucket[]; stepSeconds: number; insights?: EdgeInsights }, now: Date, windowMs: number): EdgeFacetCounts {
	return {
		total: answer.summary.total,
		decision: answer.summary.byKey.map((k) => ({ value: k.key, count: k.count })).sort(byCount),
		category: answer.insights ? [...answer.insights.byCategory].sort(byCount) : null,
		app: answer.insights ? appCounts(answer.insights.routes) : null,
		recent: recentCount(answer.series, answer.stepSeconds, now, windowMs, answer.summary.total),
	};
}
