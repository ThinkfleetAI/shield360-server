/**
 * SHIELD: seasonal forecasting — Holt-Winters on synthetic series with a
 * known daily cycle and trend, the fallbacks for short histories, the band,
 * and the first crossing of a threshold.
 */
import { firstCrossing, fitHoltWinters, forecastHoltWinters } from "@/lib/stats/holt-winters";

const daily = (hours: number, { base = 100, amp = 40, slope = 0, noise = 0 } = {}) =>
	Array.from({ length: hours }, (_, t) => base + slope * t + amp * Math.sin((2 * Math.PI * (t % 24)) / 24) + (noise ? noise * Math.sin(t * 7.3) : 0));

it("learns a daily cycle and forecasts the next day within a few percent", () => {
	const history = daily(24 * 14);
	const fit = fitHoltWinters(history, 24);
	expect(fit.method).toBe("holt_winters");
	const next = forecastHoltWinters(fit, 24);
	const truth = daily(24 * 15).slice(24 * 14);
	for (let i = 0; i < 24; i++) expect(Math.abs(next[i].value - truth[i])).toBeLessThan(5);
	// Peak and trough land on the right hours.
	const peak = next.reduce((a, b) => (b.value > a.value ? b : a));
	expect(peak.step).toBe(7); // hour 6 of the next day, sin peak
});

it("follows a steady climb, damped", () => {
	const history = daily(24 * 10, { slope: 0.5, amp: 10 });
	const fit = fitHoltWinters(history, 24);
	const next = forecastHoltWinters(fit, 48);
	const last = history[history.length - 1];
	expect(next[47].value).toBeGreaterThan(last);
	// Damping keeps 48 steps ahead below the undamped line.
	expect(next[47].value).toBeLessThan(last + 0.5 * 48 + 15);
});

it("widens the band with the steps ahead and keeps counts at or above the floor", () => {
	const fit = fitHoltWinters(daily(24 * 7, { base: 5, amp: 4, noise: 3 }), 24);
	const next = forecastHoltWinters(fit, 24, { floor: 0 });
	expect(next[23].high - next[23].low).toBeGreaterThan(next[0].high - next[0].low);
	expect(next.every((p) => p.low >= 0 && p.value >= 0)).toBe(true);
});

it("falls back to Holt's line without two seasons, and to the mean with almost nothing", () => {
	expect(fitHoltWinters([1, 2, 3, 4, 5, 6, 7, 8], 24).method).toBe("holt");
	const holt = fitHoltWinters([1, 2, 3, 4, 5, 6, 7, 8], 24);
	expect(forecastHoltWinters(holt, 1)[0].value).toBeGreaterThan(8);
	const mean = fitHoltWinters([2, 4], 24);
	expect(mean.method).toBe("mean");
	expect(forecastHoltWinters(mean, 3).map((p) => p.value)).toEqual([3, 3, 3]);
	expect(fitHoltWinters([NaN, 1, Infinity, 3, 4], 2).points).toBe(5);
});

it("finds the first step over a threshold", () => {
	const points = [1, 2, 3].map((step) => ({ step, value: step * 10, low: step * 5, high: step * 20 }));
	expect(firstCrossing(points, 15)).toBe(2);
	expect(firstCrossing(points, 15, "high")).toBe(1);
	expect(firstCrossing(points, 100)).toBeNull();
});
