import { MAD_TO_SIGMA, mad, median } from "@/lib/stats/robust";
import { BUCKET_MS, type BaselineKind } from "@/lib/behavior/shared";

// SHIELD: behavior engine — what "normal" is for one signal of one app at one
// moment, from the compact 10-minute series (shield360_behavior_series).
//
// Robust statistics only: the median and the median absolute deviation, so a
// past incident in the history does not drag the baseline toward itself. Three
// histories, most specific first:
//
//   seasonal  the same hour of the same weekday over the last four weeks
//             (Monday 09:00 is compared with earlier Mondays at 09:00)
//   hourly    the same hour of day on any day
//   rolling   the last 24 hours, for apps too new to have either
//
// Each needs a minimum number of points. With less history than WARMUP_MS
// overall, or too few points for any of them, the answer is "warming up": the
// engine records values but raises nothing, so a new app does not page anyone
// on its first day.
//
// MAD is zero for a flat series (every bucket the same). A spread of zero
// would make any change infinitely unusual, so the spread is floored at a
// share of the median and at an absolute floor per signal.

export type Point = { at: number; value: number };

export const WARMUP_MS = 24 * 60 * 60_000;
export const SEASONAL_WEEKS = 4;
export const MIN_POINTS: Record<BaselineKind, number> = { seasonal: 12, hourly: 12, rolling: 36 };
/** The spread is never less than this share of the median. */
export const RELATIVE_SPREAD_FLOOR = 0.1;

export type Baseline = {
	kind: BaselineKind;
	median: number;
	/** MAD scaled to a standard deviation, after the floors. */
	spread: number;
	points: number;
};

export type BaselineResult = { status: "ready"; baseline: Baseline } | { status: "warming"; points: number; historyMs: number };

const hourOf = (at: number) => new Date(at).getUTCHours();
const weekdayOf = (at: number) => new Date(at).getUTCDay();

/** The robust center and floored spread of some values. */
export function robustBaseline(kind: BaselineKind, values: number[], absoluteFloor: number): Baseline {
	const center = median(values);
	const raw = mad(values, center) * MAD_TO_SIGMA;
	const spread = Math.max(raw, Math.abs(center) * RELATIVE_SPREAD_FLOOR, absoluteFloor, Number.EPSILON);
	return { kind, median: center, spread, points: values.length };
}

/**
 * The baseline for the bucket starting at `target`, from points strictly
 * before it. Times are UTC: seasonality follows the clock the data was
 * stamped in, and a fixed zone keeps two runs agreeing.
 */
export function baselineFor(history: Point[], target: number, absoluteFloor: number): BaselineResult {
	const past = history.filter((p) => p.at < target && Number.isFinite(p.value));
	const oldest = past.reduce((min, p) => Math.min(min, p.at), Number.POSITIVE_INFINITY);
	const historyMs = past.length ? target - oldest : 0;
	if (historyMs < WARMUP_MS) return { status: "warming", points: past.length, historyMs };

	const hour = hourOf(target);
	const weekday = weekdayOf(target);
	const seasonalFrom = target - SEASONAL_WEEKS * 7 * 24 * 60 * 60_000;
	const seasonal = past.filter((p) => p.at >= seasonalFrom && hourOf(p.at) === hour && weekdayOf(p.at) === weekday).map((p) => p.value);
	if (seasonal.length >= MIN_POINTS.seasonal) return { status: "ready", baseline: robustBaseline("seasonal", seasonal, absoluteFloor) };

	const hourly = past.filter((p) => p.at >= seasonalFrom && hourOf(p.at) === hour).map((p) => p.value);
	if (hourly.length >= MIN_POINTS.hourly) return { status: "ready", baseline: robustBaseline("hourly", hourly, absoluteFloor) };

	const rolling = past.filter((p) => p.at >= target - WARMUP_MS).map((p) => p.value);
	if (rolling.length >= MIN_POINTS.rolling) return { status: "ready", baseline: robustBaseline("rolling", rolling, absoluteFloor) };

	return { status: "warming", points: past.length, historyMs };
}

/**
 * Count signals are zero where a bucket was processed but had no rows (an
 * app that sent nothing). `processed` is the set of bucket starts the engine
 * ran for; a bucket it never ran for stays missing, not zero, and so does
 * every bucket before the app's first observation.
 */
export function zeroFill(points: Point[], processed: number[]): Point[] {
	if (!points.length) return [];
	const byAt = new Map(points.map((p) => [p.at, p.value]));
	// Only from the app's first observation: before it, the app did not exist,
	// and zeros there would make its first real traffic look like a spike.
	const first = points.reduce((min, p) => Math.min(min, p.at), Number.POSITIVE_INFINITY);
	const done = new Set(processed.filter((at) => at >= first));
	const out: Point[] = Array.from(done, (at) => ({ at, value: byAt.get(at) ?? 0 }));
	// Points outside the processed set (written by an earlier version) are kept.
	for (const p of points) if (!done.has(p.at)) out.push(p);
	return out.sort((a, b) => a.at - b.at);
}

/** The bucket a time falls in. */
export const bucketOf = (at: number) => Math.floor(at / BUCKET_MS) * BUCKET_MS;
