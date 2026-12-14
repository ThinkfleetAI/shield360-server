import getMessage from "@/constants/messages";
import type { BehaviorEvidence, BehaviorFindingKind, BehaviorFindingView, CorrelatedChange } from "@/lib/behavior/shared";

// SHIELD: behavior engine — a finding in words, for the Behavior tab, the
// command view and the alert. Pure and client-safe. Numbers are formatted per
// signal (a rate as a percentage, latency in milliseconds, spend in dollars);
// an app is named, a person never is (findings carry none).

type Describable = Pick<BehaviorFindingView, "kind" | "signal" | "entity" | "dimension" | "value" | "evidence">;

export function formatSignalValue(signal: string, value: number | undefined | null): string {
	if (value === undefined || value === null || !Number.isFinite(value)) return "—";
	switch (signal) {
		case "error_rate":
		case "system_error_rate":
			return `${(value * 100).toFixed(value < 0.1 ? 2 : 1)}%`;
		case "latency_p50":
		case "latency_p95":
			return value >= 10_000 ? `${(value / 1000).toFixed(1)} s` : `${Math.round(value).toLocaleString()} ms`;
		case "ai_spend":
			return `$${value.toFixed(value < 10 ? 2 : 0)}`;
		default:
			return Math.round(value).toLocaleString();
	}
}

export function signalLabel(signal: string, dimension = ""): string {
	const m = getMessage();
	const base = m.BEHAVIOR_SIGNAL_LABELS[signal] || signal;
	return signal === "rasp_events" && dimension ? m.BEHAVIOR_SIGNAL_WITH_DIMENSION(base, dimension) : base;
}

export function changeSentence(change: CorrelatedChange | null | undefined): string {
	if (!change) return "";
	const m = getMessage();
	return m.BEHAVIOR_CHANGE_SENTENCE(m.BEHAVIOR_CHANGE_KIND_LABELS[change.kind] || change.kind, change.label, change.minutesBefore);
}

export function findingTitle(f: Describable): string {
	const m = getMessage();
	const what = signalLabel(f.signal, f.dimension);
	const app = f.entity || m.BEHAVIOR_NO_APP;
	const titles: Record<BehaviorFindingKind, string> = {
		spike: m.BEHAVIOR_TITLE_SPIKE(what, app),
		drop: m.BEHAVIOR_TITLE_DROP(what, app),
		drift: m.BEHAVIOR_TITLE_DRIFT(what, app),
		prediction: m.BEHAVIOR_TITLE_PREDICTION(what, app),
		new_pattern: m.BEHAVIOR_TITLE_NEW_PATTERN(app),
	};
	return titles[f.kind];
}

export function findingSummary(f: Describable): string {
	const m = getMessage();
	const e: BehaviorEvidence = f.evidence || {};
	const value = formatSignalValue(f.signal, f.value);
	const expected = formatSignalValue(f.signal, e.expected);
	let text: string;
	switch (f.kind) {
		case "spike":
		case "drop":
			text = m.BEHAVIOR_SUMMARY_ANOMALY(value, expected, Math.abs(e.score ?? 0));
			break;
		case "drift":
			text = m.BEHAVIOR_SUMMARY_DRIFT(value, expected);
			break;
		case "prediction":
			text = m.BEHAVIOR_SUMMARY_PREDICTION(signalLabel(f.signal, f.dimension), formatSignalValue(f.signal, e.threshold), e.etaMinutes ?? 0, value);
			break;
		case "new_pattern":
			text = m.BEHAVIOR_SUMMARY_NEW_PATTERN(e.occurrences ?? 0, e.template ?? "");
			break;
	}
	const change = changeSentence(e.correlatedChange);
	return change ? `${text} ${change}` : text;
}
