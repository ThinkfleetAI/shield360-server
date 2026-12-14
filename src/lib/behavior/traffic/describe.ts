import getMessage from "@/constants/messages";
import type { AnomalyFactor, AnomalyView, LearningStatus, PatternView, VolumePrediction } from "@/lib/behavior/traffic/shared";

// SHIELD: behavior learning — anomalies, behaviors, predictions and learning
// status in plain sentences ("payments-api /export got 40× its usual requests
// from a new network at 3 AM"). Pure and client-safe; every word comes from
// en.ts. Times are formatted by the caller (the viewer's own clock).

const pct = (x: number) => Math.round(x * 100);
const times = (ratio: number) => (ratio >= 10 ? Math.round(ratio) : Math.round(ratio * 10) / 10);

/** Who the anomaly is about, in words. */
export function subjectText(a: Pick<AnomalyView, "subjectKind" | "label">): string {
	const m = getMessage();
	return a.subjectKind === "client" ? m.LB_CLIENT_LABEL(a.label) : a.subjectKind === "client_type" ? m.LB_CLIENT_TYPE_LABEL(a.label) : a.label;
}

/** One sentence for an anomaly, from its strongest factor (and a new network when it came with a spike). */
export function anomalySentence(a: Pick<AnomalyView, "subjectKind" | "label" | "factors">, when: string): string {
	const m = getMessage();
	const who = subjectText(a);
	const top = a.factors[0];
	if (!top) return m.LB_SENTENCE_GENERIC(who, when);
	const fresh = a.factors.find((f) => f.kind === "new_network");
	switch (top.kind) {
		case "volume_spike":
			return fresh && a.subjectKind !== "client" ? m.LB_SENTENCE_SPIKE_NEW_NETWORK(who, times(top.ratio ?? 1), when) : m.LB_SENTENCE_SPIKE(who, times(top.ratio ?? 1), when);
		case "volume_drop":
			return m.LB_SENTENCE_DROP(who, pct(top.ratio ?? 0), when);
		case "status_shift":
			return m.LB_SENTENCE_STATUS(who, pct(top.share ?? 0), pct(top.learnedShare ?? 0), when);
		default:
			return m.LB_SENTENCE_NOVEL[top.kind](who, top.value ?? "", pct(top.share ?? 0), when);
	}
}

/** Why, factor by factor, with the numbers. */
export function factorText(f: AnomalyFactor): string {
	const m = getMessage();
	switch (f.kind) {
		case "volume_spike":
		case "volume_drop":
			return m.LB_FACTOR_VOLUME(Math.round(f.observed ?? 0), Math.round((f.expected ?? 0) * 10) / 10);
		case "status_shift":
			return m.LB_FACTOR_STATUS(pct(f.share ?? 0), pct(f.learnedShare ?? 0));
		case "unusual_sequence":
			return m.LB_FACTOR_SEQUENCE(f.value ?? "", Math.round(f.observed ?? 0));
		default:
			return m.LB_FACTOR_NOVEL(m.LB_FACTOR_LABELS[f.kind], f.value ?? "", pct(f.share ?? 0), pct(f.learnedShare ?? 0));
	}
}

const hour = (h: number) => `${String(h).padStart(2, "0")}:00`;

export function patternSentence(p: Pick<PatternView, "detail" | "label" | "subjectKind">): string {
	const m = getMessage();
	const who = p.subjectKind === "client" ? m.LB_CLIENT_LABEL(p.label) : p.subjectKind === "client_type" ? m.LB_CLIENT_TYPE_LABEL(p.label) : p.label;
	const d = p.detail;
	switch (d.kind) {
		case "schedule":
			return m.LB_PATTERN_SCHEDULE(who, hour(d.fromHour), hour(d.toHour), pct(d.share), d.days);
		case "source":
			return m.LB_PATTERN_SOURCE(who, m.LB_FACET_LABELS[d.facet] ?? d.facet, d.value, pct(d.share));
		case "sequence":
			return m.LB_PATTERN_SEQUENCE(who, d.steps.join(" → "), pct(d.probability));
		case "toolchain":
			return m.LB_PATTERN_TOOLCHAIN(who, d.steps.join(" → "), pct(d.probability));
	}
}

export function learningText(l: LearningStatus): string {
	const m = getMessage();
	return l.phase === "ready" ? m.LB_LEARNED : m.LB_LEARNING(Math.floor(l.daysLearned), l.targetDays);
}

export function predictionText(p: VolumePrediction): string {
	const m = getMessage();
	if (p.status === "abstained") return m.LB_ABSTAIN[p.reason];
	const r = (x: number) => Math.round(x);
	return m.LB_PREDICTION(r(p.expected), r(p.low), r(p.high), p.windowMinutes, pct(p.calibratedCoverage));
}
