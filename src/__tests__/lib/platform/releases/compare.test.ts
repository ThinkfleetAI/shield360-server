import { compareMeasures, comparisonWindows, measureFrom, type ReleaseMeasure } from "@/lib/platform/releases/compare";
import { formatReleaseChange, formatReleaseValue } from "@/lib/platform/releases/format";

// SHIELD: release tracking — comparing a release with the one before it.

const HOUR = 3_600_000;
const NOW = new Date("2026-10-29T12:00:00Z");

function measure(over: Partial<ReleaseMeasure["metrics"]> = {}, counts: Partial<Omit<ReleaseMeasure, "metrics">> = {}): ReleaseMeasure {
	return {
		calls: 1000,
		costed: 1000,
		scored: 50,
		rated: 50,
		...counts,
		metrics: {
			cost_per_call: 0.01,
			tokens_per_call: 500,
			p50_latency_ms: 400,
			p95_latency_ms: 1000,
			error_rate: 0.02,
			evaluation_score: 0.8,
			guard_rate: 0.01,
			injection_rate: 0,
			feedback_score: 0.9,
			...over,
		},
	};
}

describe("comparisonWindows", () => {
	it("measures both releases over the same length, never longer than the new one has existed", () => {
		const firstSeen = new Date(NOW.getTime() - 6 * HOUR);
		const w = comparisonWindows(firstSeen, NOW, 24);
		expect(w.hours).toBe(6);
		expect(w.current).toEqual({ start: firstSeen, end: NOW });
		expect(w.previous).toEqual({ start: new Date(firstSeen.getTime() - 6 * HOUR), end: firstSeen });
	});

	it("caps the window at what was asked for and at a week", () => {
		const firstSeen = new Date(NOW.getTime() - 30 * 24 * HOUR);
		expect(comparisonWindows(firstSeen, NOW, 24).hours).toBe(24);
		expect(comparisonWindows(firstSeen, NOW, 10_000).hours).toBe(7 * 24);
	});
});

describe("compareMeasures", () => {
	const opts = { thresholdPercent: 20, minCalls: 100 };

	it("flags a metric worse by the threshold, and only that one", () => {
		const deltas = compareMeasures(measure(), measure({ p95_latency_ms: 1300, p50_latency_ms: 410 }), opts);
		const p95 = deltas.find((d) => d.metric === "p95_latency_ms")!;
		expect(p95).toMatchObject({ previous: 1000, current: 1300, change: 300, percent: 30, comparable: true, direction: "worse", regressed: true });
		const p50 = deltas.find((d) => d.metric === "p50_latency_ms")!;
		expect(p50).toMatchObject({ direction: "same", regressed: false });
		expect(deltas.filter((d) => d.regressed).map((d) => d.metric)).toEqual(["p95_latency_ms"]);
	});

	it("treats a lower score as worse and a higher one as better", () => {
		const deltas = compareMeasures(measure(), measure({ feedback_score: 0.6, evaluation_score: 0.95 }), opts);
		expect(deltas.find((d) => d.metric === "feedback_score")).toMatchObject({ direction: "worse", regressed: true });
		expect(deltas.find((d) => d.metric === "evaluation_score")).toMatchObject({ direction: "better", regressed: false });
	});

	it("needs a real move, not a percentage of nothing", () => {
		// 0.1% → 0.2% errors is double, but under the one-point floor.
		const tiny = compareMeasures(measure({ error_rate: 0.001 }), measure({ error_rate: 0.002 }), opts);
		expect(tiny.find((d) => d.metric === "error_rate")).toMatchObject({ direction: "same", regressed: false });
		// From zero, the floor alone decides.
		const fromZero = compareMeasures(measure({ injection_rate: 0 }), measure({ injection_rate: 0.02 }), opts);
		expect(fromZero.find((d) => d.metric === "injection_rate")).toMatchObject({ percent: null, regressed: true });
	});

	it("compares nothing without enough samples on both sides", () => {
		const few = compareMeasures(measure(), measure({ p95_latency_ms: 5000, feedback_score: 0.1 }, { calls: 50, rated: 3 }), opts);
		expect(few.every((d) => !d.regressed)).toBe(true);
		expect(few.find((d) => d.metric === "p95_latency_ms")?.comparable).toBe(false);
		expect(few.find((d) => d.metric === "feedback_score")?.comparable).toBe(false);
	});

	it("leaves a metric with no data on one side uncompared", () => {
		const deltas = compareMeasures(measure({ evaluation_score: null }), measure(), opts);
		expect(deltas.find((d) => d.metric === "evaluation_score")).toMatchObject({ comparable: false, change: null, direction: null });
	});
});

describe("measureFrom", () => {
	it("divides cost by calls that carried one, and rates by calls", () => {
		const m = measureFrom({
			spans: { calls: 200, costed: 100, cost: 1.5, tokens_per_call: 320, p50_ms: 210, p95_ms: 900, errors: 4 },
			evaluation: { scored: 0, score: null },
			feedback: { rated: 12, score: 0.75 },
			guardEvents: 2,
			injectionEvents: 0,
		});
		expect(m.metrics).toEqual({
			cost_per_call: 0.015,
			tokens_per_call: 320,
			p50_latency_ms: 210,
			p95_latency_ms: 900,
			error_rate: 0.02,
			evaluation_score: null,
			guard_rate: 0.01,
			injection_rate: 0,
			feedback_score: 0.75,
		});
	});

	it("is empty, not zero, with no calls", () => {
		const m = measureFrom({ spans: { calls: 0 } });
		expect(m.metrics.cost_per_call).toBeNull();
		expect(m.metrics.error_rate).toBeNull();
		expect(m.metrics.p95_latency_ms).toBeNull();
	});
});

describe("formatting", () => {
	it("shows each metric in its unit and rates' changes in points", () => {
		expect(formatReleaseValue("p95_latency_ms", 1234.4)).toBe("1,234 ms");
		expect(formatReleaseValue("error_rate", 0.0234)).toBe("2.3%");
		expect(formatReleaseValue("cost_per_call", 0.0123456)).toBe("$0.0123");
		expect(formatReleaseValue("tokens_per_call", null)).toBe("—");
		expect(formatReleaseChange("error_rate", 0.03, 150)).toBe("+3 pts");
		expect(formatReleaseChange("p95_latency_ms", -200, -20)).toBe("−20%");
	});
});
