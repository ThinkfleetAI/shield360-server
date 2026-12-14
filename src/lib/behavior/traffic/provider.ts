import { catchUp, daysLearned, hourOfWeekRates, shares, type Profile } from "@/lib/behavior/traffic/model";
import { predictNext, predictVolume } from "@/lib/behavior/traffic/predict";
import type { StoredProfile } from "@/lib/behavior/traffic/learn";
import { getLearnState, getProfile, listAnomalies } from "@/lib/behavior/traffic/store";
import {
	FACETS,
	LEARNING,
	WINDOW_MINUTES,
	subjectLabel,
	type AnomalyStatus,
	type AnomalyView,
	type LearningStatus,
	type RoutePrediction,
	type SubjectKind,
	type SubjectView,
	type VolumePrediction,
} from "@/lib/behavior/traffic/shared";

// SHIELD: behavior learning — the typed provider other features consume (the
// AI Defense command center, the rogue score, the analyst, the firewall
// fan-out). Server-only. Every call names the environment (database config)
// it reads, which the caller must already have authorized: this module does
// no authorization of its own.
//
//   behaviorAnomalies(scope, window)   anomalies in an event-time window
//   subjectProfile(scope, subject)     what is normal for one subject
//   predict(scope, subject, at?)       next window's volume (calibrated, or
//                                      abstained) and likely next routes
//   subscribeAnomalies(fn)             anomalies as the learner records them
//                                      (protect.ts; in-process)
//
// Abstentions are answers: { status: "abstained", reason } means "unknown",
// never "normal".

export { subscribeAnomalies } from "@/lib/behavior/traffic/protect";
export type { AnomalyView, SubjectView, VolumePrediction, RoutePrediction, LearningStatus } from "@/lib/behavior/traffic/shared";

export type BehaviorScope = { databaseConfigId: string };
export type Subject = { kind: SubjectKind; key: string };

export function learningOf(p: Profile): LearningStatus {
	const days = daysLearned(p);
	return {
		phase: days >= LEARNING.targetDays ? "ready" : "learning",
		daysLearned: Math.floor(days * 10) / 10,
		targetDays: LEARNING.targetDays,
		windows: p.windows,
		firstSeenAt: p.firstAt ? new Date(p.firstAt).toISOString() : null,
		lastSeenAt: p.lastAt ? new Date(p.lastAt).toISOString() : null,
	};
}

/** The window a prediction is for: the next one after `now`, in the subject's own step. */
export const nextWindow = (p: Profile, now: number) => {
	const minutes = p.source === "rollup" ? 60 : WINDOW_MINUTES;
	const step = minutes * 60_000;
	return { start: Math.floor(now / step) * step, minutes };
};

/**
 * A profile as of `now`: silent windows since it last learned are learned as
 * zero on a copy (never written), except inside gaps the engine could not read.
 */
export function asOf(p: Profile, now: number, gaps: [number, number][] = []): Profile {
	const copy: Profile = structuredClone(p);
	const { start, minutes } = nextWindow(p, now);
	catchUp(copy, start, minutes, now, (t) => gaps.some(([a, b]) => t >= a && t < b));
	return copy;
}

export function toSubjectView(stored: StoredProfile, now: number, gaps: [number, number][] = []): SubjectView {
	const p = asOf(stored.profile, now, gaps);
	const { start, minutes } = nextWindow(p, now);
	const distributions: SubjectView["distributions"] = {};
	for (const facet of FACETS) {
		const s = shares(p.dist[facet]).slice(0, 8);
		if (s.length) distributions[facet] = s;
	}
	const states = Object.entries(p.seq)
		.map(([from, row]) => [from, Object.values(row).reduce((a, b) => a + b, 0)] as const)
		.sort((a, b) => b[1] - a[1])
		.slice(0, 5);
	return {
		id: stored.id,
		kind: p.kind,
		key: p.key,
		source: p.source,
		app: p.app,
		label: subjectLabel(p.kind, p.key, p.app),
		learning: learningOf(p),
		prediction: predictVolume(p, start, minutes),
		recent: p.recent.slice(-72),
		hourOfWeek: hourOfWeekRates(p),
		distributions,
		nextRoutes: states.map(([from]) => predictNext(p, from)).flatMap((r) => (r.status === "ready" ? [{ from: r.from, next: r.next }] : [])),
		learnedAt: new Date(p.learnedAt).toISOString(),
	};
}

export async function behaviorAnomalies(scope: BehaviorScope, window: { since: Date; until?: Date }, opts: { statuses?: AnomalyStatus[]; limit?: number } = {}): Promise<AnomalyView[]> {
	return listAnomalies(scope.databaseConfigId, { since: window.since, until: window.until, statuses: opts.statuses, limit: opts.limit });
}

export async function subjectProfile(scope: BehaviorScope, subject: Subject, now = Date.now()): Promise<SubjectView | null> {
	const [stored, state] = await Promise.all([getProfile(scope.databaseConfigId, subject.kind, subject.key), getLearnState(scope.databaseConfigId)]);
	return stored ? toSubjectView(stored, now, state.gaps) : null;
}

export async function predict(
	scope: BehaviorScope,
	subject: Subject,
	at = Date.now()
): Promise<{ volume: VolumePrediction; nextRoutes: RoutePrediction[]; learning: LearningStatus | null }> {
	const [stored, state] = await Promise.all([getProfile(scope.databaseConfigId, subject.kind, subject.key), getLearnState(scope.databaseConfigId)]);
	if (!stored) return { volume: predictVolume(null, at, WINDOW_MINUTES), nextRoutes: [], learning: null };
	const p = asOf(stored.profile, at, state.gaps);
	const { start, minutes } = nextWindow(p, at);
	return { volume: predictVolume(p, start, minutes), nextRoutes: Object.keys(p.seq).slice(0, 5).map((from) => predictNext(p, from)), learning: learningOf(p) };
}
