/**
 * @jest-environment node
 *
 * The period-end forecast on synthetic series whose true month-end is known:
 * flat, growing, spiky, starting mid-month, weekday-heavy and noisy. Each is
 * forecast from the morning of 16 September 2026 (15 days spent, 15 to come)
 * and held to how close the point lands and whether the range holds the truth.
 */
import { forecastPeriod } from "@/lib/budgets/forecast";
import { addDays, daysBetween } from "@/lib/budgets/period";

const TODAY = "2026-09-16";
const MONTH = daysBetween("2026-09-01", "2026-10-01");
/** 28 days of history, ending yesterday. */
const HISTORY = daysBetween(addDays(TODAY, -28), TODAY);
const REMAINING = daysBetween(TODAY, "2026-10-01").map((day) => ({ day, weight: 1 }));

type Series = (day: string, index: number) => number;

/** Index 0 is the first history day (19 August). */
const indexOf = (day: string) => Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse(`${HISTORY[0]}T00:00:00Z`)) / 86_400_000);

function run(series: Series, extra: { seatsRemaining?: number } = {}) {
	const value = (day: string) => series(day, indexOf(day));
	const spent = MONTH.filter((d) => d < TODAY).reduce((a, d) => a + value(d), 0);
	const actual = MONTH.reduce((a, d) => a + value(d), 0) + (extra.seatsRemaining ?? 0);
	const forecast = forecastPeriod({
		spent,
		history: HISTORY.map((day) => ({ day, amount: value(day) })),
		remaining: REMAINING,
		seatsRemaining: extra.seatsRemaining,
	});
	const error = Math.abs(forecast.point - actual) / actual;
	return { forecast, actual, spent, error };
}

// A small deterministic noise source, so the "noisy" series is the same every run.
function noise(seed: number) {
	let s = seed;
	return () => {
		s = (s * 1103515245 + 12345) % 2147483648;
		return s / 2147483648 - 0.5;
	};
}

const weekend = (day: string) => [0, 6].includes(new Date(`${day}T00:00:00Z`).getUTCDay());

describe("forecastPeriod on synthetic series", () => {
	it("flat: lands exactly and the range collapses onto it", () => {
		const { forecast, actual } = run(() => 100);
		expect(actual).toBe(3000);
		expect(forecast.point).toBe(3000);
		expect(forecast.low).toBe(3000);
		expect(forecast.high).toBe(3000);
		expect(forecast.method.kind).toBe("run_rate");
		expect(forecast.method.dailyRate).toBe(100);
		expect(forecast.method.weekendFactor).toBeNull();
		expect(forecast.daily).toHaveLength(15);
		expect(forecast.daily.every((d) => d.amount === 100)).toBe(true);
	});

	it("growing: follows the trend, within 1%, and the range holds the month-end", () => {
		const { forecast, actual, error } = run((_, i) => 50 + 5 * i);
		expect(forecast.method.kind).toBe("trend");
		expect(forecast.method.trendPerDay).toBeCloseTo(5, 5);
		expect(error).toBeLessThan(0.01);
		expect(forecast.low).toBeLessThanOrEqual(actual);
		expect(forecast.high).toBeGreaterThanOrEqual(actual);
		// A flat run-rate would have missed badly; the low end still says so.
		expect(forecast.low).toBeLessThan(actual * 0.9);
	});

	it("spiky: one bad day does not set the month, and the range widens to cover it", () => {
		const { forecast, actual, error } = run((day) => (day === "2026-09-10" || day === "2026-08-28" ? 1500 : 100));
		expect(forecast.method.kind).toBe("run_rate");
		expect(error).toBeLessThan(0.1);
		expect(forecast.low).toBeLessThanOrEqual(actual);
		expect(forecast.high).toBeGreaterThanOrEqual(actual);
		// Uncertain, and said so: the range is wide.
		expect(forecast.high - forecast.low).toBeGreaterThan(actual * 0.2);
	});

	it("mid-month start: days before the first spend are not averaged in", () => {
		const { forecast, actual, spent } = run((day) => (day >= "2026-09-08" ? 200 : 0));
		expect(spent).toBe(1600);
		expect(actual).toBe(4600);
		expect(forecast.method.historyDays).toBe(8);
		expect(forecast.point).toBe(4600);
		expect(forecast.low).toBeLessThanOrEqual(actual);
		expect(forecast.high).toBeGreaterThanOrEqual(actual);
	});

	it("weekday-heavy: weights weekends by what they actually cost", () => {
		const { forecast, actual, error } = run((day) => (weekend(day) ? 20 : 100));
		expect(forecast.method.weekendFactor).toBeCloseTo(0.2, 2);
		expect(error).toBeLessThan(0.005);
		const saturday = forecast.daily.find((d) => d.day === "2026-09-19")!;
		const monday = forecast.daily.find((d) => d.day === "2026-09-21")!;
		expect(saturday.amount).toBeCloseTo(20, 1);
		expect(monday.amount).toBeCloseTo(100, 1);
		expect(forecast.low).toBeLessThanOrEqual(actual);
		expect(forecast.high).toBeGreaterThanOrEqual(actual);
	});

	it("noisy growth: within 10%, range holds the month-end", () => {
		const next = noise(7);
		const values = new Map<string, number>();
		for (const day of daysBetween(HISTORY[0], "2026-10-01")) values.set(day, (80 + 3 * indexOf(day)) * (1 + 0.4 * next()));
		const { forecast, actual, error } = run((day) => values.get(day)!);
		expect(error).toBeLessThan(0.1);
		expect(forecast.low).toBeLessThanOrEqual(actual);
		expect(forecast.high).toBeGreaterThanOrEqual(actual);
	});

	it("adds the seats still to come as committed, not forecast", () => {
		const { forecast, actual } = run(() => 100, { seatsRemaining: 450 });
		expect(actual).toBe(3450);
		expect(forecast.point).toBe(3450);
		expect(forecast.low).toBe(3450);
		expect(forecast.method.seatsRemaining).toBe(450);
		// Seats are not usage: the per-day line carries usage only.
		expect(forecast.daily[0].amount).toBe(100);
	});

	it("counts only the part of today still to come", () => {
		const forecast = forecastPeriod({
			spent: 1550,
			history: HISTORY.map((day) => ({ day, amount: 100 })),
			remaining: [{ day: TODAY, weight: 0.5 }, ...REMAINING.slice(1)],
		});
		expect(forecast.point).toBe(1550 + 50 + 1400);
		expect(forecast.method.remainingDays).toBe(14.5);
	});

	it("with no spend at all, forecasts what has been spent and committed", () => {
		const forecast = forecastPeriod({ spent: 0, history: HISTORY.map((day) => ({ day, amount: 0 })), remaining: REMAINING, seatsRemaining: 30 });
		expect(forecast.method.kind).toBe("no_usage");
		expect([forecast.low, forecast.point, forecast.high]).toEqual([30, 30, 30]);
	});

	it("with under three days of history, gives a rough rate and a wide range", () => {
		const history = HISTORY.map((day) => ({ day, amount: day >= addDays(TODAY, -2) ? 100 : 0 }));
		const forecast = forecastPeriod({ spent: 200, history, remaining: REMAINING });
		expect(forecast.method.kind).toBe("short_history");
		expect(forecast.point).toBe(200 + 1500);
		expect(forecast.low).toBe(200 + 750);
		expect(forecast.high).toBe(200 + 3000);
	});

	it("spreads a total evenly when there is no daily detail, bracketed widely", () => {
		const forecast = forecastPeriod({ spent: 280, history: HISTORY.map((day) => ({ day, amount: 10 })), remaining: REMAINING, source: "flat" });
		expect(forecast.method.kind).toBe("flat_average");
		expect(forecast.method.history).toBe("flat");
		expect(forecast.point).toBe(280 + 150);
		expect(forecast.low).toBe(280 + 105);
		expect(forecast.high).toBe(280 + 210);
	});

	it("never forecasts below what is already spent, even on a falling trend", () => {
		const { forecast, spent } = run((_, i) => Math.max(0, 400 - 12 * i));
		expect(forecast.low).toBeGreaterThanOrEqual(spent);
		expect(forecast.point).toBeGreaterThanOrEqual(spent);
		expect(forecast.daily.every((d) => d.amount >= 0)).toBe(true);
	});

	it("ignores garbage in the inputs rather than returning NaN", () => {
		const forecast = forecastPeriod({
			spent: Number.NaN,
			history: HISTORY.map((day, i) => ({ day, amount: i % 2 ? Number.POSITIVE_INFINITY : -5 })),
			remaining: REMAINING.map((r) => ({ ...r, weight: 2 })),
		});
		for (const n of [forecast.point, forecast.low, forecast.high]) expect(Number.isFinite(n)).toBe(true);
	});
});
