import { fitLine } from "@/lib/stats/robust";
import type { Baseline, Point } from "@/lib/behavior/baseline";
import { BUCKET_MINUTES, BUCKET_MS, type BehaviorFindingKind, type BehaviorSeverity, type SignalSpec } from "@/lib/behavior/shared";

// SHIELD: behavior engine — deciding, for one signal of one app, whether the
// latest bucket is unusual (a spike or a drop), whether it has been drifting
// for a while, and whether its trend will cross a line soon (a prediction).
// Pure: the run (run.ts) feeds it the baseline and the recent points.

export type Thresholds = { warning: number; critical: number };

export type Anomaly = { kind: Extract<BehaviorFindingKind, "spike" | "drop" | "drift">; severity: BehaviorSeverity; score: number };

/** Buckets in a row a level must stay high to count as drift. */
export const DRIFT_BUCKETS = 3;
/** The robust z every one of them must reach. */
export const DRIFT_Z = 2.5;

/** The spread floor a signal's baseline uses: a quarter of the smallest change that matters. */
export const absoluteFloorOf = (spec: SignalSpec) => spec.minDelta / 4;

export const robustZ = (value: number, baseline: Baseline) => (value - baseline.median) / baseline.spread;

/**
 * Whether the bucket can be judged: ratios and levels need enough traffic
 * (a 50% error rate over two requests is not a finding).
 */
export function judgeable(spec: SignalSpec, baseVolume: number | undefined): boolean {
	if (spec.minBase === undefined) return true;
	return (baseVolume ?? 0) >= spec.minBase;
}

/** A spike or a drop in the latest bucket, or null. */
export function detectAnomaly(spec: SignalSpec, value: number, baseline: Baseline, z: Thresholds, baseVolume?: number): Anomaly | null {
	if (!Number.isFinite(value) || !judgeable(spec, baseVolume)) return null;
	const score = robustZ(value, baseline);
	const delta = value - baseline.median;
	if (score >= z.warning && delta >= spec.minDelta) {
		return { kind: "spike", severity: score >= z.critical ? "critical" : "warning", score };
	}
	// A drop matters only for signals where silence is a problem, and only
	// from a level worth noticing (a fall from 3 requests to 0 is not news).
	if (spec.drops && score <= -z.warning && -delta >= spec.minDelta && baseline.median >= spec.minDelta) {
		return { kind: "drop", severity: score <= -z.critical || value === 0 ? "critical" : "warning", score };
	}
	return null;
}

/**
 * Drift: a level or ratio above normal for DRIFT_BUCKETS buckets in a row,
 * none of them a spike on its own. `recent` is the latest buckets, oldest
 * first, each with the baseline it was judged against.
 */
export function detectDrift(spec: SignalSpec, recent: { value: number; baseline: Baseline; baseVolume?: number }[], z: Thresholds): Anomaly | null {
	if (spec.kind === "count" || recent.length < DRIFT_BUCKETS) return null;
	const tail = recent.slice(-DRIFT_BUCKETS);
	const scores: number[] = [];
	for (const point of tail) {
		if (!judgeable(spec, point.baseVolume)) return null;
		const score = robustZ(point.value, point.baseline);
		if (score < DRIFT_Z || score >= z.warning) return null;
		if (point.value - point.baseline.median < spec.minDelta / 2) return null;
		scores.push(score);
	}
	return { kind: "drift", severity: "warning", score: Math.min(...scores) };
}

// ------------------------------------------------------------- predictions

/** Points the trend is fitted on: the last two hours. */
export const PREDICT_POINTS = 12;
export const PREDICT_MIN_POINTS = 6;
/** How well the line must explain the points. */
export const PREDICT_MIN_R2 = 0.6;
/** A crossing this close is critical. */
export const PREDICT_CRITICAL_MINUTES = 15;

export type Prediction = { severity: BehaviorSeverity; threshold: number; etaMinutes: number; slopePerHour: number; r2: number };

/**
 * The line a rising signal is heading for: its fixed ceiling when it has one
 * and is still below it, otherwise the top of its normal band (the critical
 * z above the baseline).
 */
export function predictionThreshold(spec: SignalSpec, baseline: Baseline, z: Thresholds, current: number): number {
	if (spec.ceiling !== undefined && current < spec.ceiling) return spec.ceiling;
	return baseline.median + z.critical * baseline.spread;
}

/**
 * When, at the current slope, the signal crosses `threshold`: fitted on the
 * last PREDICT_POINTS buckets by least squares. Null unless the fit is good,
 * the slope rises, the signal has not crossed yet, it has risen by at least
 * the signal's smallest meaningful change, and the crossing is within the
 * horizon. The same method as the budget forecast's trend
 * (lib/budgets/forecast.ts), on a shorter clock.
 */
export function predictBreach(spec: SignalSpec, points: Point[], threshold: number, horizonMinutes: number): Prediction | null {
	if (!spec.predict) return null;
	const recent = points.filter((p) => Number.isFinite(p.value)).slice(-PREDICT_POINTS);
	if (recent.length < PREDICT_MIN_POINTS) return null;
	const origin = recent[recent.length - 1].at;
	const fit = fitLine(recent.map((p) => ({ x: (p.at - origin) / BUCKET_MS, y: p.value })));
	if (!fit || fit.slope <= 0 || fit.r2 < PREDICT_MIN_R2) return null;
	const now = fit.intercept; // x = 0 is the latest bucket
	const last = recent[recent.length - 1].value;
	if (last >= threshold || now >= threshold) return null;
	if (now - (fit.intercept + fit.slope * ((recent[0].at - origin) / BUCKET_MS)) < spec.minDelta) return null;
	const etaMinutes = ((threshold - now) / fit.slope) * BUCKET_MINUTES;
	if (!(etaMinutes > 0) || etaMinutes > horizonMinutes) return null;
	return {
		severity: etaMinutes <= PREDICT_CRITICAL_MINUTES ? "critical" : "warning",
		threshold,
		etaMinutes: Math.max(1, Math.round(etaMinutes)),
		slopePerHour: fit.slope * (60 / BUCKET_MINUTES),
		r2: fit.r2,
	};
}
