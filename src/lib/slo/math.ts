import type { AlertTier, BurnTierId, Counts, SloStatus, TierReading } from "@/lib/slo/shared";

// SHIELD: SLO math — error budgets and multi-window, multi-burn-rate alerts.
//
// The method is the Google SRE workbook's ("Alerting on SLOs", chapter 5),
// which pyrra (Apache-2.0, github.com/pyrra-dev/pyrra; Dash0 runs a fork) also
// implements for Prometheus. This is a port of the arithmetic, not of code.
//
//   error budget     1 - target            (99.9% leaves 0.1% of events bad)
//   error ratio      bad / total over a window
//   burn rate        error ratio / error budget: 1 spends the budget exactly
//                    by the end of the SLO window, 14.4 spends 2% of a 28-day
//                    budget in an hour
//   budget left      1 - (error ratio over the SLO window / error budget)
//
// An alert tier fires only when the burn rate is over its factor on both a
// long window (it is significant) and a short one (it is still happening), so
// a spike that has stopped resolves within the short window instead of
// holding the alert for the long one.
//
// The tiers are the workbook's, anchored to a 28-day window as pyrra anchors
// its own: page at 14.4x over 1 h and 5 min, page at 6x over 6 h and 30 min,
// ticket at 1x over 3 days and 6 h. For a 7- or 30-day SLO every window is
// scaled by windowDays / 28 (rounded to the minute, at least one) so each
// tier still means the same share of the budget.

export const BASE_WINDOW_DAYS = 28;
const DAY_MINUTES = 24 * 60;

export const BURN_TIERS: readonly { id: BurnTierId; alert: AlertTier; factor: number; longMinutes: number; shortMinutes: number }[] = [
	{ id: "page_fast", alert: "page", factor: 14.4, longMinutes: 60, shortMinutes: 5 },
	{ id: "page_slow", alert: "page", factor: 6, longMinutes: 6 * 60, shortMinutes: 30 },
	{ id: "ticket", alert: "ticket", factor: 1, longMinutes: 3 * DAY_MINUTES, shortMinutes: 6 * 60 },
];

const EPSILON = 1e-9;

/** Below this share of budget left an SLO is at risk even with no tier firing. */
export const AT_RISK_BUDGET = 0.25;

const scaled = (minutes: number, windowDays: number) => Math.max(1, Math.round((minutes * windowDays) / BASE_WINDOW_DAYS));

/** The tiers' windows, in minutes, for an SLO window. */
export function tierWindows(windowDays: number) {
	return BURN_TIERS.map((t) => ({ ...t, longMinutes: scaled(t.longMinutes, windowDays), shortMinutes: scaled(t.shortMinutes, windowDays) }));
}

/** Every distinct window the tiers read, in minutes, shortest first. */
export function windowsToRead(windowDays: number): number[] {
	const all = tierWindows(windowDays).flatMap((t) => [t.longMinutes, t.shortMinutes]);
	return Array.from(new Set(all)).sort((a, b) => a - b);
}

/** The share of events allowed to be bad: 1 - target%. */
export function errorBudget(targetPercent: number): number {
	return Math.max(0, 1 - targetPercent / 100);
}

/** Bad / total; null with no events. Good counts above the total are treated as the total. */
export function errorRatio(c: Counts): number | null {
	if (!(c.total > 0)) return null;
	const bad = Math.max(0, c.total - Math.min(c.good, c.total));
	return bad / c.total;
}

/** How fast the budget is being spent: 1 spends it exactly over the SLO window. */
export function burnRate(c: Counts, targetPercent: number): number | null {
	const ratio = errorRatio(c);
	const budget = errorBudget(targetPercent);
	if (ratio === null || budget <= 0) return null;
	return ratio / budget;
}

/** The share of the window's budget left: 1 untouched, 0 used up, below 0 overspent. */
export function budgetRemaining(c: Counts, targetPercent: number): number | null {
	const ratio = errorRatio(c);
	const budget = errorBudget(targetPercent);
	if (ratio === null || budget <= 0) return null;
	return 1 - ratio / budget;
}

/** The share of an SLO window's budget a tier spends before it fires: factor × long / window. */
export function budgetSpentBeforeFiring(factor: number, longMinutes: number, windowDays: number): number {
	return (factor * longMinutes) / (windowDays * DAY_MINUTES);
}

/**
 * Each tier's burn rates over its two windows and whether it fires: both over
 * the factor. `counts` maps a window in minutes to its counts; a window it
 * does not hold reads as no data, which never fires.
 */
export function evaluateTiers(counts: Map<number, Counts>, targetPercent: number, windowDays: number): TierReading[] {
	return tierWindows(windowDays).map((t) => {
		const long = counts.get(t.longMinutes);
		const short = counts.get(t.shortMinutes);
		const longBurn = long ? burnRate(long, targetPercent) : null;
		const shortBurn = short ? burnRate(short, targetPercent) : null;
		// Over the factor, allowing for float error (1.44% of 99.9% is 14.400000000000002).
		const over = (b: number | null) => b !== null && b > t.factor + EPSILON;
		const firing = over(longBurn) && over(shortBurn);
		return { id: t.id, alert: t.alert, factor: t.factor, longMinutes: t.longMinutes, shortMinutes: t.shortMinutes, longBurn, shortBurn, firing };
	});
}

/** breached: the budget is used up; at risk: a tier fires or little budget is left. */
export function sloStatus(remaining: number | null, tiers: TierReading[]): SloStatus {
	if (remaining === null) return "no_data";
	if (remaining <= 0) return "breached";
	if (tiers.some((t) => t.firing) || remaining < AT_RISK_BUDGET) return "at_risk";
	return "healthy";
}

/** Targets a suggestion picks from, highest first. */
export const TARGET_LADDER = [99.99, 99.95, 99.9, 99.5, 99, 98, 95, 90] as const;

/**
 * A target the app already meets: the highest step of the ladder at or under
 * what it achieved. Null with nothing observed or under the lowest step.
 */
export function suggestTarget(observed: number | null): number | null {
	if (observed === null || !Number.isFinite(observed)) return null;
	const percent = observed * 100;
	for (const t of TARGET_LADDER) if (percent >= t) return t;
	return null;
}

/**
 * The share of requests within a latency threshold, estimated from duration
 * quantiles: the highest level whose value is at or under the threshold
 * (0 when even the lowest is over it). `levels` and `valuesMs` line up.
 */
export function shareUnderThreshold(levels: readonly number[], valuesMs: (number | null)[], thresholdMs: number): number | null {
	let share: number | null = null;
	levels.forEach((level, i) => {
		const v = valuesMs[i];
		if (v === null || v === undefined || !Number.isFinite(v)) return;
		if (share === null) share = 0;
		if (v <= thresholdMs && level > (share as number)) share = level;
	});
	return share;
}

/** Sums counts. */
export function addCounts(...all: Counts[]): Counts {
	return all.reduce((acc, c) => ({ good: acc.good + c.good, total: acc.total + c.total }), { good: 0, total: 0 });
}
