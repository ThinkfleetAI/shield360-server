import type { ReleaseMetric } from "./compare";

// SHIELD: release tracking — a release metric in its own unit. Pure and
// client-safe: the Releases tab and the alert titles both use it.

const RATE_METRICS: readonly string[] = ["error_rate", "guard_rate", "injection_rate", "evaluation_score", "feedback_score"];

export function formatReleaseValue(metric: ReleaseMetric | string, n: number | null): string {
	if (n === null || !Number.isFinite(n)) return "—";
	switch (metric) {
		case "cost_per_call":
			return `$${n.toLocaleString("en-US", { maximumSignificantDigits: 3 })}`;
		case "p50_latency_ms":
		case "p95_latency_ms":
			return `${Math.round(n).toLocaleString("en-US")} ms`;
		case "tokens_per_call":
			return Math.round(n).toLocaleString("en-US");
		default:
			return RATE_METRICS.includes(metric) ? `${(n * 100).toLocaleString("en-US", { maximumFractionDigits: 1 })}%` : n.toLocaleString("en-US");
	}
}

/** A change as a signed percentage, or the absolute change in points for rates and scores. */
export function formatReleaseChange(metric: ReleaseMetric | string, change: number | null, percent: number | null): string {
	if (change === null || !Number.isFinite(change)) return "—";
	const sign = change > 0 ? "+" : change < 0 ? "−" : "";
	if (RATE_METRICS.includes(metric)) {
		return `${sign}${Math.abs(change * 100).toLocaleString("en-US", { maximumFractionDigits: 1 })} pts`;
	}
	if (percent === null || !Number.isFinite(percent)) return `${sign}${formatReleaseValue(metric, Math.abs(change))}`;
	return `${sign}${Math.abs(percent).toLocaleString("en-US", { maximumFractionDigits: 1 })}%`;
}
