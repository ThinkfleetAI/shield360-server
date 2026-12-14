import { hourOfWeek, OTHER, type Profile } from "@/lib/behavior/traffic/model";
import { LEARNING, MODEL_LIMITS, type PredictionBasis, type RoutePrediction, type VolumePrediction } from "@/lib/behavior/traffic/shared";

// SHIELD: behavior learning — predictions with calibrated intervals and
// honest abstention (MemMesh's prediction discipline, for traffic).
//
//   point     the learned rate for the window's hour of the week; with too
//             few observations there, the same hour of day on any day; with
//             too few of those, the subject's overall mean. With too little
//             of any, the engine abstains ("thin_history").
//   interval  split conformal: the profile keeps the normalized residuals
//             |actual − predicted| ÷ √(predicted + 1) of its own past
//             predictions; the interval's half-width is their
//             ⌈(n+1)·0.9⌉-th smallest × √(predicted + 1). It covers 90% of
//             windows when traffic behaves as it has, whatever its shape —
//             no Gaussian assumption. Fewer than LEARNING.minResiduals
//             residuals: the engine abstains ("uncalibrated") rather than show
//             an interval it cannot stand behind.
//   honesty   the profile also counts how often its intervals actually held.
//             The coverage it reports is shrunk toward the nominal 90% by
//             (n·realized + K·nominal) ÷ (n + K), K = 10 (MemMesh's calibration
//             shrinkage): a short track record cannot claim more than it has.
//
// An abstention is an answer, not an error. Callers must read it as
// "unknown", never as "nothing will happen".

export const CALIBRATION_K = 10;

export type PointEstimate = { expected: number; basis: PredictionBasis; spread: number } | null;

/** The learned hourly rate for a moment, and which history it came from. Null: too little history. */
export function pointRate(p: Profile, at: number): PointEstimate {
	const slot = hourOfWeek(at);
	const { mean, variance, n } = p.slots;
	if (n[slot] >= LEARNING.minSlotObservations) return { expected: mean[slot], basis: "seasonal", spread: Math.sqrt(variance[slot]) };
	const hour = slot % 24;
	let sum = 0;
	let sq = 0;
	let count = 0;
	for (let d = 0; d < 7; d++) {
		const s = d * 24 + hour;
		if (!n[s]) continue;
		sum += mean[s] * n[s];
		sq += (variance[s] + mean[s] * mean[s]) * n[s];
		count += n[s];
	}
	if (count >= LEARNING.minSlotObservations) {
		const m = sum / count;
		return { expected: m, basis: "hour_of_day", spread: Math.sqrt(Math.max(0, sq / count - m * m)) };
	}
	if (p.windows >= LEARNING.minWindowsForFlat) {
		let total = 0;
		let weight = 0;
		for (let s = 0; s < n.length; s++) {
			total += mean[s] * n[s];
			weight += n[s];
		}
		if (weight > 0) return { expected: total / weight, basis: "flat", spread: 0 };
	}
	return null;
}

/** The expected count in a window of `minutes` starting at `at`. */
export function pointFor(p: Profile, at: number, minutes: number): PointEstimate {
	const r = pointRate(p, at);
	if (!r) return null;
	const k = minutes / 60;
	return { expected: r.expected * k, basis: r.basis, spread: r.spread * k };
}

export const scaleOf = (expected: number) => Math.sqrt(Math.max(0, expected) + 1);

/** The conformal quantile of the stored residuals at the nominal coverage, or null when too few. */
export function conformalQuantile(residuals: readonly number[], coverage: number = LEARNING.coverage): number | null {
	const clean = residuals.filter((r) => Number.isFinite(r) && r >= 0);
	if (clean.length < LEARNING.minResiduals) return null;
	const sorted = [...clean].sort((a, b) => a - b);
	const rank = Math.min(sorted.length, Math.ceil((sorted.length + 1) * coverage));
	return sorted[rank - 1];
}

/** Realized coverage shrunk toward the nominal: honest with a short record. */
export function calibratedCoverage(hits: number, misses: number, nominal: number = LEARNING.coverage): number {
	const n = hits + misses;
	if (n <= 0) return nominal;
	return (n * (hits / n) + CALIBRATION_K * nominal) / (n + CALIBRATION_K);
}

export function predictVolume(p: Profile | null, at: number, minutes: number): VolumePrediction {
	if (!p) return { status: "abstained", at, reason: "unknown_subject" };
	const point = pointFor(p, at, minutes);
	if (!point) return { status: "abstained", at, reason: "thin_history" };
	const q = conformalQuantile(p.cal.residuals);
	if (q === null) return { status: "abstained", at, reason: "uncalibrated" };
	const half = q * scaleOf(point.expected);
	const n = p.cal.hits + p.cal.misses;
	return {
		status: "ready",
		at,
		windowMinutes: minutes,
		expected: point.expected,
		low: Math.max(0, point.expected - half),
		high: point.expected + half,
		basis: point.basis,
		coverage: n ? p.cal.hits / n : 0,
		calibratedCoverage: calibratedCoverage(p.cal.hits, p.cal.misses),
		residuals: p.cal.residuals.length,
	};
}

/**
 * Records how the prediction made for a window turned out: its residual joins
 * the calibration set, and whether the interval held is counted. Called with
 * the prediction made *before* the window was learned.
 */
export function recordOutcome(p: Profile, prediction: VolumePrediction, point: PointEstimate, actual: number) {
	if (point) {
		const r = Math.abs(actual - point.expected) / scaleOf(point.expected);
		p.cal.residuals = [...p.cal.residuals, r].slice(-MODEL_LIMITS.residuals);
	}
	if (prediction.status === "ready") {
		if (actual >= prediction.low && actual <= prediction.high) p.cal.hits++;
		else p.cal.misses++;
		// The track record forgets slowly, like the residuals.
		const n = p.cal.hits + p.cal.misses;
		if (n > MODEL_LIMITS.residuals * 4) {
			p.cal.hits *= 0.5;
			p.cal.misses *= 0.5;
		}
	}
}

/** The likeliest next steps after `from`, Laplace-smoothed; abstains below LEARNING.minTransitions. */
export function predictNext(p: Profile | null, from: string, top = 3): RoutePrediction {
	if (!p) return { status: "abstained", from, reason: "unknown_subject" };
	const row = p.seq[from];
	const total = row ? Object.values(row).reduce((s, c) => s + c, 0) : 0;
	if (!row || total < LEARNING.minTransitions) return { status: "abstained", from, reason: "no_transitions" };
	const states = Object.keys(row).length + 1;
	const next = Object.entries(row)
		.filter(([to]) => to !== OTHER)
		.map(([route, c]) => ({ route, probability: (c + 1) / (total + states) }))
		.sort((a, b) => b.probability - a.probability || a.route.localeCompare(b.route))
		.slice(0, top);
	return { status: "ready", from, next, transitions: total };
}

/** P(to | from) with Laplace smoothing; null when the model knows too little about `from`. */
export function transitionProbability(p: Profile, from: string, to: string): number | null {
	const row = p.seq[from];
	const total = row ? Object.values(row).reduce((s, c) => s + c, 0) : 0;
	if (!row || total < LEARNING.minTransitions) return null;
	const states = Object.keys(row).length + 1;
	return ((row[to] ?? 0) + 1) / (total + states);
}
