// SHIELD: log triage — which field values set a target set of records (the
// errors) apart from a baseline (every record under the same filter, over the
// same window). Pure and client-safe; the bounded reads are in ./read.ts.
//
// The score
// ---------
// For a value v of a field:
//   t = target records with v,   T = target records sampled
//   b = baseline records with v, B = baseline records sampled
//
//   score = ln( ((t + a) / (T - t + a)) / ((b + a) / (B - b + a)) ),  a = 0.5
//
// the log of the odds ratio of v in the target against the baseline, with the
// Haldane-Anscombe correction (a = 0.5 added to each cell) so a value never
// seen in the baseline gets a large but finite score instead of infinity.
// A score of 0 means the value is as common in the target as in the
// baseline; each +0.69 doubles its odds in the target. A value is listed only
// when it is over-represented (t/T > b/B) and seen in at least
// TRIAGE_MIN_TARGET_COUNT target records (the floor), so a value seen once or
// twice is never listed however lopsided. Ties are
// broken by the larger target count, then by field and value, so the order is
// stable.

import type { FilterScope } from "@/lib/platform/filter-query/model";

/** Added to each cell of the 2x2 table (Haldane-Anscombe). */
export const TRIAGE_SMOOTHING = 0.5;
/** A value must be seen in this many target records to be listed. */
export const TRIAGE_MIN_TARGET_COUNT = 5;
/** Rows returned at most. */
export const TRIAGE_MAX_ROWS = 25;

export type TriageField = { scope: FilterScope; key: string };
export type TriageCount = TriageField & { value: string; target: number; baseline: number };
export type TriageTotals = { target: number; baseline: number };
export type TriageRow = TriageField & {
	value: string;
	targetCount: number;
	baselineCount: number;
	/** Share of the target records with the value, 0 to 1. */
	targetShare: number;
	/** Share of the baseline records with the value, 0 to 1. */
	baselineShare: number;
	score: number;
};

export type TriageScoreOptions = { smoothing?: number; minTargetCount?: number; limit?: number };

const clampCount = (n: number, max: number) => (Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), max) : 0);

/** The smoothed log odds ratio of a value in the target against the baseline. */
export function triageLogOdds(t: number, T: number, b: number, B: number, a = TRIAGE_SMOOTHING): number {
	const targetOdds = (t + a) / (Math.max(T - t, 0) + a);
	const baselineOdds = (b + a) / (Math.max(B - b, 0) + a);
	return Math.log(targetOdds / baselineOdds);
}

/** The over-represented values, best first. */
export function scoreTriage(counts: readonly TriageCount[], totals: TriageTotals, options: TriageScoreOptions = {}): TriageRow[] {
	const a = options.smoothing ?? TRIAGE_SMOOTHING;
	const floor = options.minTargetCount ?? TRIAGE_MIN_TARGET_COUNT;
	const limit = options.limit ?? TRIAGE_MAX_ROWS;
	const T = clampCount(totals.target, Number.MAX_SAFE_INTEGER);
	const B = clampCount(totals.baseline, Number.MAX_SAFE_INTEGER);
	if (!T || !B) return [];
	const rows: TriageRow[] = [];
	for (const c of counts) {
		const t = clampCount(c.target, T);
		const b = clampCount(c.baseline, B);
		if (t < floor) continue;
		const targetShare = t / T;
		const baselineShare = b / B;
		if (targetShare <= baselineShare) continue;
		rows.push({
			scope: c.scope,
			key: c.key,
			value: c.value,
			targetCount: t,
			baselineCount: b,
			targetShare,
			baselineShare,
			score: triageLogOdds(t, T, b, B, a),
		});
	}
	rows.sort(
		(x, y) =>
			y.score - x.score ||
			y.targetCount - x.targetCount ||
			x.scope.localeCompare(y.scope) ||
			x.key.localeCompare(y.key) ||
			x.value.localeCompare(y.value)
	);
	return rows.slice(0, limit);
}

/** A share as a whole percentage for the row text ("62%"); below 1% keeps one decimal. */
export function formatShare(share: number): string {
	const pct = Math.max(0, Math.min(1, share)) * 100;
	if (pct > 0 && pct < 1) return `${pct.toFixed(1)}%`;
	return `${Math.round(pct)}%`;
}
