import { isWeekend } from "@/lib/budgets/period";
import type { Forecast, ForecastMethodKind, HistorySource } from "@/lib/budgets/shared";
// SHIELD: behavior engine — the line fit and robust helpers are shared with lib/behavior.
import { fitLine, mean, median, sum } from "@/lib/stats/robust";

// Where spend is heading by the end of the period, by a method a finance
// reader can check with a calculator:
//
//   1. History. The last 28 complete days of usage cost (seats excluded), in
//      the organisation's zone. Days before the first day with any spend are
//      dropped, so a project that started collecting mid-month is not averaged
//      with days it did not exist.
//   2. Weekends. When the history holds at least five weekdays and two weekend
//      days, and a weekend day costs at least 20% more or less than a weekday,
//      weekend days are weighted by that ratio. Otherwise every day counts the
//      same.
//   3. Run-rate. What a weekday costs, averaged over the last 14 days, with
//      one-off spikes (over three times the typical day) counted at three
//      times the typical day so that one bad day does not set the month.
//   4. Trend. With ten or more days, a straight line is fitted through the
//      daily costs. When it explains most of the variation (R² ≥ 0.6) the
//      point forecast follows the line instead of the flat rate: spend that is
//      climbing steadily is forecast to keep climbing.
//   5. Seats. What subscriptions still cost for the rest of the period is
//      added as committed — they are known, not forecast.
//   6. Range. Low and high span the 7-day, 14-day and 28-day rates, the rate
//      with spikes left in, and the trend line, widened by normal day-to-day
//      variation (1.28 standard deviations of the daily error, scaled by the
//      square root of the days left: roughly an 80% band).
//
// Everything is returned alongside the numbers so the screen can show its
// working rather than one confident figure.

export type DayAmount = { day: string; amount: number };
export type RemainingDay = { day: string; weight: number };

export type ForecastInput = {
	/** Spent so far in the period, on the budget's basis (seats included for "total"). */
	spent: number;
	/** Complete days before today, oldest first, zero-filled. */
	history: DayAmount[];
	/** Days left in the period, today first with the share of it still to come. */
	remaining: RemainingDay[];
	/** Seat cost still to come in the period; 0 on the charged basis. */
	seatsRemaining?: number;
	/** Where the history came from. */
	source?: HistorySource;
};

export const FORECAST_WINDOW_DAYS = 28;
const POINT_DAYS = 14;
const RECENT_DAYS = 7;
const SPIKE_CAP = 3;
const TREND_MIN_DAYS = 10;
const TREND_MIN_R2 = 0.6;
const WEEKEND_MIN_DIFFERENCE = 0.2;
const Z_80 = 1.28;

const finite = (value: unknown) => {
	const n = Number(value);
	return Number.isFinite(n) ? n : 0;
};
const cents = (value: number) => Math.round(value * 100) / 100;

export function forecastPeriod(input: ForecastInput): Forecast {
	const spent = Math.max(0, finite(input.spent));
	const seats = Math.max(0, finite(input.seatsRemaining));
	const source: HistorySource = input.source ?? "own";
	const remaining = input.remaining.map((r) => ({ day: r.day, weight: Math.min(1, Math.max(0, finite(r.weight))) }));
	const remainingDays = sum(remaining.map((r) => r.weight));

	let history = input.history.slice(-FORECAST_WINDOW_DAYS).map((h) => ({ day: h.day, amount: Math.max(0, finite(h.amount)) }));
	const first = history.findIndex((h) => h.amount > 0);
	history = first < 0 ? [] : history.slice(first);

	const done = (
		kind: ForecastMethodKind,
		usage: { point: number; low: number; high: number },
		rates: { daily: number; recent: number; window: number },
		dayRate: (day: string, index: number) => number,
		weekendFactor: number | null,
		trendPerDay: number | null
	): Forecast => {
		const point = Math.max(0, usage.point);
		const low = Math.min(point, Math.max(0, usage.low));
		const high = Math.max(point, usage.high);
		const scaleLow = point > 0 ? low / point : 0;
		const scaleHigh = point > 0 ? high / point : 0;
		return {
			point: cents(spent + point + seats),
			low: cents(spent + low + seats),
			high: cents(spent + high + seats),
			method: {
				kind,
				historyDays: history.length,
				dailyRate: cents(rates.daily),
				weekendFactor: weekendFactor === null ? null : Math.round(weekendFactor * 100) / 100,
				recentRate: cents(rates.recent),
				windowRate: cents(rates.window),
				trendPerDay: trendPerDay === null ? null : cents(trendPerDay),
				remainingDays: Math.round(remainingDays * 100) / 100,
				seatsRemaining: cents(seats),
				history: source,
			},
			daily: remaining.map((r, i) => {
				const amount = dayRate(r.day, i) * r.weight;
				return { day: r.day, amount: cents(amount), low: cents(amount * scaleLow), high: cents(amount * scaleHigh) };
			}),
		};
	};

	if (!history.length) {
		return done("no_usage", { point: 0, low: 0, high: 0 }, { daily: 0, recent: 0, window: 0 }, () => 0, null, null);
	}

	// A total spread evenly has no daily shape to read: its average, widely bracketed.
	if (source === "flat") {
		const rate = mean(history.map((h) => h.amount));
		const usage = rate * remainingDays;
		return done("flat_average", { point: usage, low: usage * 0.7, high: usage * 1.4 }, { daily: rate, recent: rate, window: rate }, () => rate, null, null);
	}

	if (history.length < 3) {
		const rate = mean(history.map((h) => h.amount));
		const usage = rate * remainingDays;
		return done("short_history", { point: usage, low: usage * 0.5, high: usage * 2 }, { daily: rate, recent: rate, window: rate }, () => rate, null, null);
	}

	// Weekends, when the history shows they differ.
	const weekdays = history.filter((h) => !isWeekend(h.day)).map((h) => h.amount);
	const weekends = history.filter((h) => isWeekend(h.day)).map((h) => h.amount);
	let weekendFactor: number | null = null;
	if (weekdays.length >= 5 && weekends.length >= 2 && mean(weekdays) > 0) {
		const ratio = Math.min(3, Math.max(0, mean(weekends) / mean(weekdays)));
		if (Math.abs(ratio - 1) >= WEEKEND_MIN_DIFFERENCE) weekendFactor = ratio;
	}
	const weight = (day: string) => (isWeekend(day) ? (weekendFactor ?? 1) : 1);

	// Spikes capped at a multiple of the typical (weekday-equivalent) day.
	const typical = median(history.filter((h) => weight(h.day) > 0 && h.amount > 0).map((h) => h.amount / weight(h.day)));
	const capped = history.map((h) => ({ day: h.day, amount: typical > 0 ? Math.min(h.amount, SPIKE_CAP * typical * weight(h.day)) : h.amount }));

	// Cost per weekday-equivalent over a run of days.
	const rateOf = (rows: DayAmount[]) => {
		const weights = sum(rows.map((r) => weight(r.day)));
		return weights > 0 ? sum(rows.map((r) => r.amount)) / weights : 0;
	};
	const windowRate = rateOf(capped);
	const recentRate = rateOf(capped.slice(-RECENT_DAYS)) || windowRate;
	const pointRate = rateOf(capped.slice(-POINT_DAYS)) || windowRate;
	const rawRate = rateOf(history.slice(-POINT_DAYS)) || windowRate;
	const project = (rate: number) => sum(remaining.map((r) => rate * weight(r.day) * r.weight));

	// A steady trend, fitted on weekday-equivalent costs.
	let trend: { intercept: number; slope: number } | null = null;
	if (history.length >= TREND_MIN_DAYS) {
		const points = capped
			.map((h, x) => ({ x, w: weight(h.day), amount: h.amount }))
			.filter((p) => p.w > 0)
			.map((p) => ({ x: p.x, y: p.amount / p.w }));
		const fit = fitLine(points);
		if (fit && fit.r2 >= TREND_MIN_R2) trend = fit;
	}
	// Remaining day i sits at x = history.length + i: the history ends yesterday and today is next.
	const trendAt = (i: number) => (trend ? Math.max(0, trend.intercept + trend.slope * (history.length + i)) : 0);
	const trendUsage = trend ? sum(remaining.map((r, i) => trendAt(i) * weight(r.day) * r.weight)) : null;

	const pointUsage = trendUsage ?? project(pointRate);
	const expected = (h: DayAmount, x: number) =>
		(trend ? Math.max(0, trend.intercept + trend.slope * x) : pointRate) * weight(h.day);
	const residuals = history.slice(-POINT_DAYS).map((h, i, rows) => {
		const x = history.length - rows.length + i;
		return h.amount - expected(h, x);
	});
	const sd = Math.sqrt(sum(residuals.map((r) => r * r)) / Math.max(1, residuals.length - 1));
	const band = Z_80 * sd * Math.sqrt(remainingDays);

	const scenarios = [project(windowRate), project(recentRate), project(pointRate), project(rawRate), pointUsage];
	if (trendUsage !== null) scenarios.push(trendUsage);
	const usage = {
		point: pointUsage,
		low: Math.min(...scenarios) - band,
		high: Math.max(...scenarios) + band,
	};

	const dayRate = trend
		? (day: string, i: number) => trendAt(i) * weight(day)
		: (day: string) => pointRate * weight(day);
	return done(
		trend ? "trend" : "run_rate",
		usage,
		{ daily: trend ? trendAt(0) : pointRate, recent: recentRate, window: windowRate },
		dayRate,
		weekendFactor,
		trend ? trend.slope : null
	);
}
