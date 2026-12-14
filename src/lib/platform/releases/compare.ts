// SHIELD: release tracking — comparing a release with the one before it.
//
// Pure: the numbers come from read.ts. Both releases are measured over
// windows of the same length so neither is favoured by more traffic or a
// quieter hour: the new release from when it was first seen, the previous one
// over the same length of time just before that. A window is never longer
// than the comparison window asked for, nor than the new release has existed.
//
// A metric regresses when it moves the wrong way by at least the threshold
// percentage of the previous value and by at least the metric's own floor (so
// 0.1% → 0.2% errors is not a 100% regression). With a previous value of zero
// only the floor applies. A metric is compared only when both sides have
// enough samples: calls for span metrics, scored spans for evaluations,
// ratings for feedback.

export const RELEASE_METRICS = [
	"cost_per_call",
	"tokens_per_call",
	"p50_latency_ms",
	"p95_latency_ms",
	"error_rate",
	"evaluation_score",
	"guard_rate",
	"injection_rate",
	"feedback_score",
] as const;
export type ReleaseMetric = (typeof RELEASE_METRICS)[number];

export const isReleaseMetric = (value: unknown): value is ReleaseMetric =>
	typeof value === "string" && (RELEASE_METRICS as readonly string[]).includes(value);

type MetricDefinition = {
	/** Whether a higher value is worse. */
	higherIsWorse: boolean;
	/** The least absolute move that can count as a regression, in the metric's unit. */
	floor: number;
	/** What the sample is: calls, scored spans, or ratings. */
	sample: "calls" | "scored" | "rated";
};

export const METRIC_DEFINITIONS: Record<ReleaseMetric, MetricDefinition> = {
	cost_per_call: { higherIsWorse: true, floor: 0.000001, sample: "calls" },
	tokens_per_call: { higherIsWorse: true, floor: 1, sample: "calls" },
	p50_latency_ms: { higherIsWorse: true, floor: 25, sample: "calls" },
	p95_latency_ms: { higherIsWorse: true, floor: 50, sample: "calls" },
	error_rate: { higherIsWorse: true, floor: 0.01, sample: "calls" },
	evaluation_score: { higherIsWorse: false, floor: 0.05, sample: "scored" },
	guard_rate: { higherIsWorse: true, floor: 0.01, sample: "calls" },
	injection_rate: { higherIsWorse: true, floor: 0.005, sample: "calls" },
	feedback_score: { higherIsWorse: false, floor: 0.05, sample: "rated" },
};

/** Evaluations and ratings compared only with at least this many on each side. */
export const MIN_SCORED = 10;

export const DEFAULT_COMPARISON_HOURS = 24;
export const MAX_COMPARISON_HOURS = 7 * 24;

/** What one release measured over its window. Null: nothing to measure (no evaluations, no ratings). */
export type ReleaseMeasure = {
	calls: number;
	/** Calls that carried a recorded cost. */
	costed: number;
	scored: number;
	rated: number;
	metrics: Record<ReleaseMetric, number | null>;
};

export type MetricDelta = {
	metric: ReleaseMetric;
	previous: number | null;
	current: number | null;
	/** current − previous, when both are known. */
	change: number | null;
	/** The change as a percentage of the previous value; null when it was zero or unknown. */
	percent: number | null;
	/** Whether both sides had enough samples to compare. */
	comparable: boolean;
	/** "worse", "better", or "same" (within the floor); null when not comparable. */
	direction: "worse" | "better" | "same" | null;
	/** Worse beyond the threshold percentage and the metric's floor. */
	regressed: boolean;
};

export type ComparisonWindows = { current: { start: Date; end: Date }; previous: { start: Date; end: Date }; hours: number };

const HOUR = 3_600_000;

/**
 * The two windows a comparison reads: the new release from its first sighting,
 * the previous one over the same length just before it.
 */
export function comparisonWindows(currentFirstSeen: Date, now: Date, hours: number): ComparisonWindows {
	const wanted = Math.min(Math.max(hours, 1), MAX_COMPARISON_HOURS) * HOUR;
	const length = Math.max(0, Math.min(wanted, now.getTime() - currentFirstSeen.getTime()));
	const start = currentFirstSeen.getTime();
	return {
		current: { start: new Date(start), end: new Date(start + length) },
		previous: { start: new Date(start - length), end: new Date(start) },
		hours: Math.round((length / HOUR) * 100) / 100,
	};
}

function sampleOf(measure: ReleaseMeasure, sample: MetricDefinition["sample"]): number {
	return sample === "calls" ? measure.calls : sample === "scored" ? measure.scored : measure.rated;
}

/** Each metric's change from `previous` to `current`, and whether it regressed beyond `thresholdPercent`. */
export function compareMeasures(
	previous: ReleaseMeasure,
	current: ReleaseMeasure,
	{ thresholdPercent, minCalls }: { thresholdPercent: number; minCalls: number }
): MetricDelta[] {
	return RELEASE_METRICS.map((metric) => {
		const def = METRIC_DEFINITIONS[metric];
		const before = previous.metrics[metric];
		const after = current.metrics[metric];
		const minimum = def.sample === "calls" ? minCalls : Math.max(MIN_SCORED, 1);
		const comparable =
			before !== null && after !== null && sampleOf(previous, def.sample) >= minimum && sampleOf(current, def.sample) >= minimum;
		const change = before !== null && after !== null ? after - before : null;
		const percent = change !== null && before ? (change / Math.abs(before)) * 100 : null;
		let direction: MetricDelta["direction"] = null;
		let regressed = false;
		if (comparable && change !== null) {
			const worse = def.higherIsWorse ? change : -change;
			direction = Math.abs(change) < def.floor ? "same" : worse > 0 ? "worse" : "better";
			if (direction === "worse") {
				regressed = before === 0 ? true : Math.abs(change / (before as number)) * 100 >= thresholdPercent;
			}
		}
		return { metric, previous: before, current: after, change, percent, comparable, direction, regressed };
	});
}

const safeDiv = (a: number, b: number): number | null => (b > 0 && Number.isFinite(a) ? a / b : null);
const n = (value: unknown): number => {
	const v = Number(value);
	return Number.isFinite(v) ? v : 0;
};
const nullable = (value: unknown): number | null => {
	if (value === null || value === undefined || value === "") return null;
	const v = Number(value);
	return Number.isFinite(v) ? v : null;
};

/** One release's measure, from the rows read.ts reads. */
export function measureFrom(rows: {
	spans?: Record<string, unknown> | null;
	evaluation?: Record<string, unknown> | null;
	feedback?: Record<string, unknown> | null;
	guardEvents?: number | null;
	injectionEvents?: number | null;
}): ReleaseMeasure {
	const spans = rows.spans || {};
	const calls = n(spans.calls);
	const scored = n(rows.evaluation?.scored);
	const rated = n(rows.feedback?.rated);
	return {
		calls,
		costed: n(spans.costed),
		scored,
		rated,
		metrics: {
			// Cost per call over calls that carried a cost: a call the SDK could not price is not free.
			cost_per_call: safeDiv(n(spans.cost), n(spans.costed)),
			tokens_per_call: calls ? nullable(spans.tokens_per_call) : null,
			p50_latency_ms: calls ? nullable(spans.p50_ms) : null,
			p95_latency_ms: calls ? nullable(spans.p95_ms) : null,
			error_rate: safeDiv(n(spans.errors), calls),
			evaluation_score: scored ? nullable(rows.evaluation?.score) : null,
			guard_rate: rows.guardEvents === null || rows.guardEvents === undefined ? null : safeDiv(rows.guardEvents, calls),
			injection_rate: rows.injectionEvents === null || rows.injectionEvents === undefined ? null : safeDiv(rows.injectionEvents, calls),
			feedback_score: rated ? nullable(rows.feedback?.score) : null,
		},
	};
}
