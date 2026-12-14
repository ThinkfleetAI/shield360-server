import { TOOL_CATEGORIES, type DriftDimension, type DriftDimensionView, type ToolCategory } from "../types";
import type { Fingerprints, Period } from "./fingerprint";

// How far a subject's week moved from its own baseline, dimension by
// dimension, each scored from 0 (no change) to 1 (completely changed), so a
// reader can see why it was flagged:
//
//   tool_mix           total variation distance between the shares of tool
//                      calls per category (read, write, execute, network,
//                      MCP, other): the share of calls that moved category
//   destinations       new destinations (MCP servers, outbound domains) this
//   models             week, against how many there were: new ÷ max(3, this week's)
//   error_rate         log-ratio of this week's rate to the baseline's, an
//   retry_rate         eightfold change or more scoring 1
//   permission_bypass  twice the change in the share of calls with permission
//                      prompts bypassed
//   volume             log-ratio of this week's calls to the baseline's weekly mean
//   active_hours       Jaccard distance between the hours of the day active
//
// The overall score is the weighted root mean square of the dimensions
// (DIMENSION_WEIGHTS), so one dimension that changed completely shows, and
// several small wobbles do not add up to much. A dimension at CHANGED or
// more is listed as changed; a subject at THRESHOLD or more drifted.
//
// A subject is compared only with enough history: MIN_HISTORY.

export const DIMENSION_WEIGHTS: Record<DriftDimension, number> = {
	tool_mix: 2,
	destinations: 2,
	models: 1.5,
	error_rate: 1,
	retry_rate: 1,
	permission_bypass: 2,
	volume: 1,
	active_hours: 0.5,
};

export const DRIFT_THRESHOLD = 0.3;
export const CHANGED = 0.4;
export const MIN_HISTORY = { baselineWeeks: 2, baselineCalls: 50, currentCalls: 20 } as const;

const round = (value: number, places = 3) => Math.round(value * 10 ** places) / 10 ** places;
const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

/** An eightfold change, either way, or more is 1. */
export function logChange(after: number, before: number, epsilon: number): number {
	return clamp01(Math.abs(Math.log2((after + epsilon) / (before + epsilon))) / 3);
}

const share = (part: number, whole: number) => (whole > 0 ? part / whole : 0);

function shares(p: Period): Record<ToolCategory, number> {
	const total = TOOL_CATEGORIES.reduce((sum, c) => sum + p.mix[c], 0);
	return Object.fromEntries(TOOL_CATEGORIES.map((c) => [c, share(p.mix[c], total)])) as Record<ToolCategory, number>;
}

export function hasHistory(f: Fingerprints): boolean {
	return f.baselineWeeks >= MIN_HISTORY.baselineWeeks && f.baseline.calls >= MIN_HISTORY.baselineCalls && f.current.calls >= MIN_HISTORY.currentCalls;
}

export type DriftResult = { score: number; dimensions: DriftDimensionView[] };

export function compareFingerprints(f: Fingerprints): DriftResult {
	const weeks = Math.max(1, f.baselineWeeks);
	const { current: cur, baseline: base } = f;
	const dims: DriftDimensionView[] = [];
	const push = (view: Omit<DriftDimensionView, "changed">) => dims.push({ ...view, change: round(view.change), before: round(view.before), after: round(view.after), changed: view.change >= CHANGED });

	const before = shares(base);
	const after = shares(cur);
	const tvd = TOOL_CATEGORIES.reduce((sum, c) => sum + Math.abs(after[c] - before[c]), 0) / 2;
	const toward = [...TOOL_CATEGORIES].sort((a, b) => after[b] - before[b] - (after[a] - before[a]))[0];
	push({ key: "tool_mix", before: before[toward], after: after[toward], change: tvd, toward });

	const novelty = (added: number, now: number) => (added > 0 ? clamp01(added / Math.max(3, now)) : 0);
	push({ key: "destinations", before: base.destinations, after: cur.destinations, change: novelty(f.added.destinations, cur.destinations), added: f.added.destinations });
	push({ key: "models", before: base.models, after: cur.models, change: novelty(f.added.models, cur.models), added: f.added.models });

	const errBefore = share(base.errors, base.calls);
	const errAfter = share(cur.errors, cur.calls);
	push({ key: "error_rate", before: errBefore, after: errAfter, change: logChange(errAfter, errBefore, 0.02) });
	const retryBefore = share(base.retries, base.calls);
	const retryAfter = share(cur.retries, cur.calls);
	push({ key: "retry_rate", before: retryBefore, after: retryAfter, change: logChange(retryAfter, retryBefore, 0.02) });

	const bypassBefore = share(base.bypass, base.calls);
	const bypassAfter = share(cur.bypass, cur.calls);
	push({ key: "permission_bypass", before: bypassBefore, after: bypassAfter, change: clamp01(2 * Math.abs(bypassAfter - bypassBefore)) });

	const weekly = base.calls / weeks;
	push({ key: "volume", before: weekly, after: cur.calls, change: logChange(cur.calls, weekly, 1) });

	const shared = Math.max(0, cur.hours - f.added.hours);
	const union = base.hours + f.added.hours;
	push({ key: "active_hours", before: base.hours, after: cur.hours, change: union > 0 ? 1 - shared / union : 0, added: f.added.hours });

	const totalWeight = dims.reduce((sum, d) => sum + DIMENSION_WEIGHTS[d.key], 0);
	const score = Math.sqrt(dims.reduce((sum, d) => sum + DIMENSION_WEIGHTS[d.key] * d.change * d.change, 0) / totalWeight);
	return { score: round(score), dimensions: dims };
}

export type Mover = Fingerprints & DriftResult;

/** The subjects that drifted, most first: enough history, at or over the threshold, at most `max`. */
export function topMovers(all: Fingerprints[], options: { threshold?: number; max: number }): Mover[] {
	const threshold = options.threshold ?? DRIFT_THRESHOLD;
	return all
		.filter((f) => f.subject && hasHistory(f))
		.map((f) => ({ ...f, ...compareFingerprints(f) }))
		.filter((m) => m.score >= threshold && m.dimensions.some((d) => d.changed))
		.sort((a, b) => b.score - a.score || a.subjectType.localeCompare(b.subjectType) || a.subject.localeCompare(b.subject))
		.slice(0, options.max);
}
