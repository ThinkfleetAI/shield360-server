/**
 * @jest-environment node
 *
 * The behavior engine's math on fixed fixtures: robust statistics and their
 * edge cases, baselines (seasonal, hourly, rolling, warm-up, flat series),
 * zero-filling, spike/drop/drift detection and slope predictions.
 */
import { MAD_TO_SIGMA, fitLine, mad, median } from "@/lib/stats/robust";
import { WARMUP_MS, baselineFor, bucketOf, robustBaseline, zeroFill, type Point } from "@/lib/behavior/baseline";
import { absoluteFloorOf, detectAnomaly, detectDrift, predictBreach, predictionThreshold, robustZ } from "@/lib/behavior/detect";
import { BUCKET_MS, SENSITIVITY_Z, SIGNAL_SPECS } from "@/lib/behavior/shared";

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
// Wednesday 2026-10-28 14:00 UTC.
const TARGET = Date.UTC(2026, 9, 28, 14, 0, 0);
const Z = SENSITIVITY_Z.normal;

/** Every bucket for `days` days before `end`, valued by `f(at)`. */
function series(end: number, days: number, f: (at: number) => number): Point[] {
	const out: Point[] = [];
	for (let at = end - days * DAY; at < end; at += BUCKET_MS) out.push({ at, value: f(at) });
	return out;
}

describe("robust statistics", () => {
	it("takes the median of odd, even and empty sets, ignoring non-finite values", () => {
		expect(median([3, 1, 2])).toBe(2);
		expect(median([4, 1, 3, 2])).toBe(2.5);
		expect(median([])).toBe(0);
		expect(median([1, Number.NaN, 3, Number.POSITIVE_INFINITY])).toBe(2);
	});

	it("gives MAD 0 for a flat series and for fewer than two values", () => {
		expect(mad([5, 5, 5, 5])).toBe(0);
		expect(mad([7])).toBe(0);
		expect(mad([])).toBe(0);
	});

	it("is not moved by one outlier where a standard deviation would be", () => {
		const calm = [10, 11, 9, 10, 12, 10, 9, 11];
		expect(mad([...calm, 10_000])).toBe(mad([...calm, 10]));
	});

	it("fits a line and reports how well it explains the points", () => {
		const fit = fitLine([0, 1, 2, 3].map((x) => ({ x, y: 2 * x + 1 })));
		expect(fit).toEqual({ intercept: 1, slope: 2, r2: 1 });
		expect(fitLine([{ x: 1, y: 1 }, { x: 1, y: 2 }])).toBeNull();
		expect(fitLine([{ x: 0, y: 1 }])).toBeNull();
	});
});

describe("baselines", () => {
	const floor = absoluteFloorOf(SIGNAL_SPECS.request_rate);

	it("is warming up with less than a day of history, whatever the number of points", () => {
		const young = series(TARGET, 0.9, () => 100);
		const result = baselineFor(young, TARGET, floor);
		expect(result.status).toBe("warming");
		expect(baselineFor([], TARGET, floor).status).toBe("warming");
	});

	it("uses the same weekday and hour when four weeks are there (seasonality)", () => {
		// Wednesdays at 14:00 are busy (500); every other hour is quiet (100).
		const history = series(TARGET, 28, (at) => (new Date(at).getUTCDay() === 3 && new Date(at).getUTCHours() === 14 ? 500 : 100));
		const result = baselineFor(history, TARGET, floor);
		expect(result.status).toBe("ready");
		if (result.status !== "ready") return;
		expect(result.baseline.kind).toBe("seasonal");
		expect(result.baseline.median).toBe(500);
		// 500 at Wednesday 14:00 is normal; it would be a spike against the hourly or rolling history.
		expect(detectAnomaly(SIGNAL_SPECS.request_rate, 500, result.baseline, Z)).toBeNull();
	});

	it("falls back to the same hour on any day, then to the last 24 hours", () => {
		const twoDays = series(TARGET, 2, (at) => (new Date(at).getUTCHours() === 14 ? 300 : 100));
		const hourly = baselineFor(twoDays, TARGET, floor);
		expect(hourly.status === "ready" && hourly.baseline.kind).toBe("hourly");
		expect(hourly.status === "ready" && hourly.baseline.median).toBe(300);

		// A day and a bit, but only from 15:00 yesterday: no 14:00 points at all.
		const sparse = series(TARGET, 1.05, () => 100).filter((p) => new Date(p.at).getUTCHours() !== 14);
		const rolling = baselineFor(sparse, TARGET, floor);
		expect(rolling.status === "ready" && rolling.baseline.kind).toBe("rolling");
	});

	it("never uses the bucket being judged, or later ones", () => {
		const history = series(TARGET, 3, () => 100);
		const withFuture = [...history, { at: TARGET, value: 1e9 }, { at: TARGET + BUCKET_MS, value: 1e9 }];
		const result = baselineFor(withFuture, TARGET, floor);
		expect(result.status === "ready" && result.baseline.median).toBe(100);
	});

	it("floors the spread of a flat series so any change is not infinitely unusual", () => {
		const flat = robustBaseline("rolling", Array(50).fill(200), floor);
		expect(flat.spread).toBe(20); // 10% of the median
		const zero = robustBaseline("rolling", Array(50).fill(0), floor);
		expect(zero.spread).toBe(floor);
		const noisy = robustBaseline("rolling", [90, 110, 95, 105, 100, 80, 120], floor);
		expect(noisy.spread).toBeCloseTo(Math.max(MAD_TO_SIGMA * 10, 10), 5);
	});

	it("zero-fills processed buckets of a count signal, from the app's first observation only", () => {
		const processed = [0, 1, 2, 3, 4].map((i) => TARGET + i * BUCKET_MS);
		const filled = zeroFill([{ at: TARGET + 2 * BUCKET_MS, value: 7 }], processed);
		expect(filled).toEqual([
			{ at: TARGET + 2 * BUCKET_MS, value: 7 },
			{ at: TARGET + 3 * BUCKET_MS, value: 0 },
			{ at: TARGET + 4 * BUCKET_MS, value: 0 },
		]);
		expect(zeroFill([], processed)).toEqual([]);
		expect(bucketOf(TARGET + 123_456)).toBe(TARGET);
	});
});

describe("anomalies", () => {
	const baseline = { kind: "seasonal" as const, median: 100, spread: 10, points: 24 };

	it("flags a spike by robust z, critical past the critical z", () => {
		expect(detectAnomaly(SIGNAL_SPECS.request_rate, 150, baseline, Z)).toMatchObject({ kind: "spike", severity: "warning", score: 5 });
		expect(detectAnomaly(SIGNAL_SPECS.request_rate, 200, baseline, Z)).toMatchObject({ kind: "spike", severity: "critical" });
		expect(detectAnomaly(SIGNAL_SPECS.request_rate, 130, baseline, Z)).toBeNull();
		expect(robustZ(130, baseline)).toBe(3);
	});

	it("ignores changes smaller than the signal's smallest meaningful change", () => {
		const tiny = { kind: "rolling" as const, median: 1, spread: 0.1, points: 50 };
		// 10 times the spread, but 1 error log more is not news.
		expect(detectAnomaly(SIGNAL_SPECS.error_log_rate, 2, tiny, Z)).toBeNull();
	});

	it("flags a drop only for signals where silence is a problem", () => {
		expect(detectAnomaly(SIGNAL_SPECS.request_rate, 0, baseline, Z)).toMatchObject({ kind: "drop", severity: "critical" });
		expect(detectAnomaly(SIGNAL_SPECS.request_rate, 55, baseline, Z)).toMatchObject({ kind: "drop", severity: "warning" });
		expect(detectAnomaly(SIGNAL_SPECS.error_log_rate, 0, baseline, Z)).toBeNull();
	});

	it("does not judge a ratio over too little traffic", () => {
		const rate = { kind: "seasonal" as const, median: 0.01, spread: 0.005, points: 24 };
		expect(detectAnomaly(SIGNAL_SPECS.error_rate, 0.5, rate, Z, 3)).toBeNull();
		expect(detectAnomaly(SIGNAL_SPECS.error_rate, 0.5, rate, Z, 500)).toMatchObject({ kind: "spike", severity: "critical" });
	});

	it("flags drift when a level stays moderately high for three buckets", () => {
		const b = { kind: "seasonal" as const, median: 400, spread: 50, points: 24 };
		const point = (value: number) => ({ value, baseline: b, baseVolume: 100 });
		expect(detectDrift(SIGNAL_SPECS.latency_p95, [point(540), point(550), point(560)], Z)).toMatchObject({ kind: "drift", severity: "warning" });
		// One bucket back to normal breaks it; so does too little traffic, and count signals never drift.
		expect(detectDrift(SIGNAL_SPECS.latency_p95, [point(540), point(410), point(560)], Z)).toBeNull();
		expect(detectDrift(SIGNAL_SPECS.latency_p95, [point(540), { ...point(550), baseVolume: 2 }, point(560)], Z)).toBeNull();
		expect(detectDrift(SIGNAL_SPECS.request_rate, [point(540), point(550), point(560)], Z)).toBeNull();
	});
});

describe("predictions", () => {
	const at = (i: number) => TARGET - (11 - i) * BUCKET_MS;

	it("predicts when a rising error rate crosses its ceiling at the current slope", () => {
		// 1% rising 0.25 points per bucket: 3.75% now, 5% in five buckets (50 minutes).
		const points = Array.from({ length: 12 }, (_, i) => ({ at: at(i), value: 0.01 + 0.0025 * i }));
		const baseline = { kind: "seasonal" as const, median: 0.01, spread: 0.003, points: 24 };
		const threshold = predictionThreshold(SIGNAL_SPECS.error_rate, baseline, Z, 0.0375);
		expect(threshold).toBe(0.05);
		const prediction = predictBreach(SIGNAL_SPECS.error_rate, points, threshold, 60);
		expect(prediction).toMatchObject({ severity: "warning", etaMinutes: 50 });
		expect(prediction!.slopePerHour).toBeCloseTo(0.015, 6);
		// Outside a 30-minute horizon it is not reported.
		expect(predictBreach(SIGNAL_SPECS.error_rate, points, threshold, 30)).toBeNull();
	});

	it("is critical when the crossing is close", () => {
		const points = Array.from({ length: 12 }, (_, i) => ({ at: at(i), value: 0.005 + 0.004 * i }));
		expect(predictBreach(SIGNAL_SPECS.error_rate, points, 0.05, 60)).toMatchObject({ severity: "critical", etaMinutes: 3 });
	});

	it("uses the top of the normal band when there is no ceiling", () => {
		const baseline = { kind: "seasonal" as const, median: 400, spread: 50, points: 24 };
		expect(predictionThreshold(SIGNAL_SPECS.latency_p95, baseline, Z, 500)).toBe(800);
		// Already past its ceiling: the band takes over.
		const rate = { kind: "seasonal" as const, median: 0.06, spread: 0.01, points: 24 };
		expect(predictionThreshold(SIGNAL_SPECS.error_rate, rate, Z, 0.07)).toBeCloseTo(0.14, 6);
	});

	it("predicts nothing from a noisy, flat, falling, already-crossed or short series", () => {
		const noisy = Array.from({ length: 12 }, (_, i) => ({ at: at(i), value: i % 2 ? 0.04 : 0.001 }));
		expect(predictBreach(SIGNAL_SPECS.error_rate, noisy, 0.05, 60)).toBeNull();
		const falling = Array.from({ length: 12 }, (_, i) => ({ at: at(i), value: 0.04 - 0.002 * i }));
		expect(predictBreach(SIGNAL_SPECS.error_rate, falling, 0.05, 60)).toBeNull();
		const crossed = Array.from({ length: 12 }, (_, i) => ({ at: at(i), value: 0.03 + 0.003 * i }));
		expect(predictBreach(SIGNAL_SPECS.error_rate, crossed, 0.05, 60)).toBeNull();
		const short = Array.from({ length: 4 }, (_, i) => ({ at: at(i), value: 0.01 * i }));
		expect(predictBreach(SIGNAL_SPECS.error_rate, short, 0.05, 60)).toBeNull();
		// A rise smaller than the signal's smallest meaningful change.
		const creeping = Array.from({ length: 12 }, (_, i) => ({ at: at(i), value: 0.01 + 0.0001 * i }));
		expect(predictBreach(SIGNAL_SPECS.error_rate, creeping, 0.0125, 600)).toBeNull();
		// Signals without predictions.
		expect(predictBreach(SIGNAL_SPECS.request_rate, Array.from({ length: 12 }, (_, i) => ({ at: at(i), value: 10 * i })), 1000, 600)).toBeNull();
	});

	it("keeps WARMUP_MS at a day", () => {
		expect(WARMUP_MS).toBe(DAY);
	});
});
