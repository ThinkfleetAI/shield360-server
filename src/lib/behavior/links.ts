// SHIELD: behavior engine — where a finding's evidence lives. Pure and
// client-safe: the app's logs and traces over the finding's window (an hour
// before it began to a quarter-hour after it was last seen), and a question for
// Rex that names the finding.

import { SIGNAL_SPECS, isBehaviorSignal, type BehaviorFindingView } from "./shared";
import { LOGS_PATH, LOGS_TRACES_PATH } from "@/lib/platform/logs/links";

export const FINDING_LEAD_MS = 60 * 60 * 1000;
export const FINDING_TAIL_MS = 15 * 60 * 1000;

type Linkable = Pick<BehaviorFindingView, "id" | "signal" | "entity" | "firstSeenAt" | "lastSeenAt">;

export function findingWindow(f: Pick<Linkable, "firstSeenAt" | "lastSeenAt">, now: Date = new Date()): { start: Date; end: Date } {
	const first = new Date(f.firstSeenAt);
	const last = new Date(f.lastSeenAt);
	const start = new Date((Number.isNaN(first.getTime()) ? now.getTime() : first.getTime()) - FINDING_LEAD_MS);
	const end = new Date(Math.min(now.getTime(), (Number.isNaN(last.getTime()) ? now.getTime() : last.getTime()) + FINDING_TAIL_MS));
	return { start, end: end > start ? end : now };
}

function telemetryHref(tab: "logs" | "traces", f: Linkable, now?: Date): string {
	const { start, end } = findingWindow(f, now);
	const params = new URLSearchParams({ tr: "CUSTOM", ts: start.toISOString(), te: end.toISOString() });
	if (f.entity) params.set("services", f.entity);
	return `${tab === "logs" ? LOGS_PATH : LOGS_TRACES_PATH}?${params.toString()}`;
}

/** Logs first for log signals and new patterns, traces first for request signals; security findings get both. */
export function findingLinks(f: Linkable, now?: Date): { logs: string; traces: string; primary: "logs" | "traces" } {
	const fromLogs = f.signal === "log_pattern" || (isBehaviorSignal(f.signal) && SIGNAL_SPECS[f.signal].source === "logs");
	return { logs: telemetryHref("logs", f, now), traces: telemetryHref("traces", f, now), primary: fromLogs ? "logs" : "traces" };
}

/** Rex, asked about this finding, opened from the Behavior page with the finding selected. */
export function findingRexHref(f: Linkable, title: string): string {
	const prompt = `Investigate this behavior finding: ${title} (app ${f.entity || "unknown"}, first seen ${f.firstSeenAt}, last seen ${f.lastSeenAt}). What changed, which traces and logs explain it, and what should we do?`;
	const params = new URLSearchParams({ prompt, from: `/telemetry/behavior?finding=${f.id}` });
	return `/chat?${params.toString()}`;
}
