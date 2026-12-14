import { isOverload, MissingTable, type TenantIO } from "@/lib/behavior/io";
import { catchUp, compact, daysLearned, learn, newProfile, remember, type Observation, type Profile } from "@/lib/behavior/traffic/model";
import { agentObservations, edgeObservations, rollupHours, rollupObservations, subjectId, type SubjectObservation } from "@/lib/behavior/traffic/observe";
import { discover, type Discovery } from "@/lib/behavior/traffic/patterns";
import { predictVolume, recordOutcome } from "@/lib/behavior/traffic/predict";
import { scoreWindow } from "@/lib/behavior/traffic/score";
import { agentQuery, edgeQuery, READ_LIMITS, rollupQuery, sequenceQuery, type Sql } from "@/lib/behavior/traffic/sql";
import { DAY_MS, HOUR_MS, MODEL_LIMITS, WINDOW_MS, type AnomalyFactor, type AnomalyProvenance, type AnomalySeverity, type RunStatus, type SubjectKind, type SubjectSource } from "@/lib/behavior/traffic/shared";

// SHIELD: behavior learning — one environment's learning run. Every behavior
// engine tick (ten minutes), after the behavior engine's own run:
//
//   1. Read. The windows since the last run (at most READ_LIMITS.rawWindowMs,
//      normally one) from Edge's request spans and agent spans; once an hour
//      the new hours of the span rollups (the first run reads the last four
//      weeks of rollups, so apps and routes start with their weekly shape).
//   2. Score. Each subject seen is caught up on the windows it was silent in,
//      then its window is predicted and scored against its profile *before*
//      the window is learned (score.ts); apps are scored even when silent, so
//      traffic stopping is seen.
//   3. Learn. The window is folded in, unless it scored as anomalous
//      (quarantined, model.ts), and the prediction's outcome joins the
//      calibration set (predict.ts).
//   4. Record. Unusual windows become anomalies with their factors and
//      provenance; the protect hook decides what, if anything, happens
//      (protect.ts); hourly, behaviors are discovered from the profiles.
//
// Bounded and fail-safe: a fixed number of reads per run, each with the
// limits in sql.ts; a source whose read fails, is refused for size or time,
// or has no table yet is skipped for this run and its windows are recorded
// as a gap (never learned as silence) — and the run status says so. Subjects
// per kind are capped; the quietest are evicted.

export const LEARN_LIMITS = {
	/** Data younger than this is not read: late spans are still arriving. */
	lagMs: 2 * 60_000,
	/** Gaps remembered per environment. */
	gaps: 50,
	/** Patterns are discovered at most this often. */
	patternEveryMs: HOUR_MS,
	/** Client profiles patterns are discovered from (the busiest). */
	patternClients: 200,
} as const;

export type Env = { databaseConfigId: string; projectId: string; organisationId: string };

export type StoredProfile = { id: string; profile: Profile };

export type LearnState = {
	edgeUntil: number | null;
	rollupUntil: number | null;
	patternsAt: number | null;
	gaps: [number, number][];
	status: RunStatus["sources"];
};

export type AnomalyCandidate = {
	subjectKind: SubjectKind;
	subjectKey: string;
	app: string;
	source: SubjectSource;
	windowStart: number;
	windowEnd: number;
	score: number;
	confidence: number;
	severity: AnomalySeverity;
	factors: AnomalyFactor[];
	provenance: AnomalyProvenance;
	observation: Observation;
	blockTarget: string | null;
};

export type RecordedAnomaly = AnomalyCandidate & { id: string; created: boolean };

export type LearnStore = {
	state(env: Env): Promise<LearnState>;
	saveState(env: Env, state: LearnState, now: number): Promise<void>;
	/** Profiles of these subjects, and every profile of these kinds. */
	profiles(env: Env, ids: { kind: SubjectKind; key: string }[], allOfKinds: SubjectKind[]): Promise<Map<string, StoredProfile>>;
	/** The busiest profiles of a kind. */
	busiest(env: Env, kind: SubjectKind, limit: number): Promise<StoredProfile[]>;
	/** Profiles per kind now stored. */
	counts(env: Env): Promise<Partial<Record<SubjectKind, number>>>;
	saveProfiles(env: Env, profiles: Profile[], now: number): Promise<void>;
	/** Drops the quietest profiles of a kind over its cap; the number dropped. */
	evict(env: Env, kind: SubjectKind, keep: number): Promise<number>;
	recordAnomalies(env: Env, anomalies: AnomalyCandidate[], now: number): Promise<RecordedAnomaly[]>;
	savePatterns(env: Env, discoveries: Discovery[], now: number): Promise<void>;
};

export type LearnDeps = {
	store: LearnStore;
	io: TenantIO;
	/** What happens with each anomaly recorded: the protect hook and any subscribers. Never throws. */
	onAnomalies(env: Env, anomalies: RecordedAnomaly[], now: number): Promise<void>;
	clock(): number;
};

export type LearnOutcome = {
	status: "ok" | "idle";
	windows: number;
	subjects: number;
	anomalies: number;
	sources: RunStatus["sources"];
};

type Row = Record<string, unknown>;

const iso = (ms: number) => new Date(ms).toISOString();
const windowFloor = (ms: number) => Math.floor(ms / WINDOW_MS) * WINDOW_MS;
const hourFloor = (ms: number) => Math.floor(ms / HOUR_MS) * HOUR_MS;

/** The raw window to read: from where the last run stopped, at most READ_LIMITS.rawWindowMs, up to the last complete window. */
export function rawWindowFor(edgeUntil: number | null, now: number): { from: number; to: number; gap: [number, number] | null } | null {
	const to = windowFloor(now - LEARN_LIMITS.lagMs);
	const start = edgeUntil ?? to - WINDOW_MS;
	if (to <= start) return null;
	const from = Math.max(start, to - READ_LIMITS.rawWindowMs);
	return { from, to, gap: from > start ? [start, from] : null };
}

/** The rollup hours to read: all complete hours since the last read; the first time, the last READ_LIMITS.rollupDays days. */
export function rollupWindowFor(rollupUntil: number | null, now: number): { from: number; to: number; bootstrap: boolean } | null {
	const to = hourFloor(now - LEARN_LIMITS.lagMs);
	const from = rollupUntil ?? to - READ_LIMITS.rollupDays * DAY_MS;
	if (to <= from) return null;
	return { from: Math.max(from, to - READ_LIMITS.rollupDays * DAY_MS), to, bootstrap: rollupUntil === null };
}

const inGap = (gaps: [number, number][]) => (start: number) => gaps.some(([a, b]) => start >= a && start < b);

function addGap(state: LearnState, gap: [number, number]) {
	state.gaps = [...state.gaps, gap].slice(-LEARN_LIMITS.gaps);
}

/** The network a block of this anomaly would act on: the client itself, or a route's one dominant new network. */
export function blockTargetOf(kind: SubjectKind, key: string, factors: AnomalyFactor[]): string | null {
	if (kind === "client") return key;
	if (kind === "route") {
		const fresh = factors.find((f) => f.kind === "new_network");
		if (fresh?.value && (fresh.share ?? 0) >= 0.5) return fresh.value;
	}
	return null;
}

type Scored = { profiles: Map<string, Profile>; anomalies: AnomalyCandidate[]; subjects: number };

/**
 * Scores and learns one batch of observations against loaded profiles.
 * `silentApps`: app profiles of this source that saw nothing in the window
 * are scored with a zero (traffic stopping). Pure apart from the profiles it
 * changes; exported for tests.
 */
export function scoreAndLearn(
	obs: SubjectObservation[],
	loaded: Map<string, StoredProfile>,
	ctx: { now: number; source: SubjectSource; gaps: [number, number][]; caps: Partial<Record<SubjectKind, number>>; counts: Partial<Record<SubjectKind, number>>; score: boolean; window?: { start: number; minutes: number } }
): Scored {
	const changed = new Map<string, Profile>();
	const anomalies: AnomalyCandidate[] = [];
	const gap = inGap(ctx.gaps);
	const counts = { ...ctx.counts };
	const present = new Set(obs.map((o) => subjectId(o.kind, o.key)));
	const all = [...obs];
	if (ctx.window && ctx.score) {
		for (const [id, stored] of loaded) {
			const p = stored.profile;
			if (p.kind !== "app" || p.source !== ctx.source || present.has(id)) continue;
			all.push({ kind: "app", key: p.key, source: p.source, app: p.app, observation: { start: ctx.window.start, minutes: ctx.window.minutes, count: 0 } });
		}
	}
	// Sequence models first, so a client's path is judged against what its app and its kind of client normally do.
	const modelOf = (o: SubjectObservation): Profile | null => {
		if (o.kind === "client") {
			// Client paths are "app route" steps, as the kind-of-client model learns them.
			const type = Object.keys(o.observation.facets?.client_type ?? {})[0];
			return (type && loaded.get(subjectId("client_type", type))?.profile) || null;
		}
		if (o.kind === "agent") return loaded.get(subjectId("agent", o.key))?.profile ?? null;
		return null;
	};
	for (const o of all) {
		const id = subjectId(o.kind, o.key);
		const stored = loaded.get(id);
		let p = stored?.profile ?? null;
		const step = o.observation.minutes;
		if (!p) {
			const cap = ctx.caps[o.kind] ?? MODEL_LIMITS.subjectsPerKind[o.kind];
			// At the cap, a newcomer is admitted only if it is busy; eviction then drops the quietest.
			if ((counts[o.kind] ?? 0) >= cap && o.observation.count < 10) continue;
			p = newProfile(o.kind, o.key, o.source, o.app, ctx.now);
			counts[o.kind] = (counts[o.kind] ?? 0) + 1;
			learn(p, o.observation, ctx.now);
			changed.set(id, p);
			continue;
		}
		catchUp(p, o.observation.start, step, ctx.now, gap);
		if (ctx.score) {
			const prediction = predictVolume(p, o.observation.start, step);
			const s = scoreWindow(p, o.observation, modelOf(o));
			recordOutcome(p, prediction, s.point, o.observation.count);
			remember(p, [o.observation.start, o.observation.count, s.point?.expected ?? -1, prediction.status === "ready" ? prediction.low : -1, prediction.status === "ready" ? prediction.high : -1]);
			if (s.severity) {
				anomalies.push({
					subjectKind: p.kind,
					subjectKey: p.key,
					app: p.app,
					source: p.source,
					windowStart: o.observation.start,
					windowEnd: o.observation.start + step * 60_000,
					score: s.score,
					confidence: s.confidence,
					severity: s.severity,
					factors: s.factors,
					provenance: {
						profileId: stored?.id || null,
						windowsLearned: p.windows,
						daysLearned: Math.round(daysLearned(p) * 10) / 10,
						baseline: s.point?.basis ?? null,
						windowStart: o.observation.start,
						windowEnd: o.observation.start + step * 60_000,
						source: p.source,
						confirmed: p.feedback.confirmed,
						dismissed: p.feedback.dismissed,
					},
					observation: o.observation,
					blockTarget: blockTargetOf(p.kind, p.key, s.factors),
				});
			}
			learn(p, o.observation, ctx.now, s.quarantine);
		} else learn(p, o.observation, ctx.now);
		changed.set(id, p);
	}
	return { profiles: changed, anomalies, subjects: all.length };
}

async function read(io: TenantIO, q: Sql): Promise<Row[]> {
	return io.read(q.sql, q.params, { missingTable: "throw" });
}

function failure(err: unknown): { status: "skipped" | "unavailable"; reason: string } {
	if (err instanceof MissingTable) return { status: "unavailable", reason: "no_table" };
	if (isOverload(err)) return { status: "skipped", reason: "too_large" };
	return { status: "skipped", reason: "read_failed" };
}

/** One environment's run. Never reads more than READ_LIMITS.queriesPerRun times. */
export async function learnEnvironment(env: Env, deps: LearnDeps): Promise<LearnOutcome> {
	const now = deps.clock();
	const state = await deps.store.state(env);
	const sources: RunStatus["sources"] = { ...state.status };
	const outcome: LearnOutcome = { status: "idle", windows: 0, subjects: 0, anomalies: 0, sources };
	const counts = await deps.store.counts(env);
	const caps = MODEL_LIMITS.subjectsPerKind;
	const allAnomalies: AnomalyCandidate[] = [];
	const toSave = new Map<string, Profile>();

	const load = async (obs: SubjectObservation[], source: SubjectSource) => {
		const ids = obs.map((o) => ({ kind: o.kind, key: o.key }));
		const kinds: SubjectKind[] = source === "edge" ? ["app", "client_type"] : source === "rollup" ? ["app"] : [];
		const loaded = await deps.store.profiles(env, ids, kinds);
		// A profile changed earlier in this run is the one to build on.
		for (const [id, p] of toSave) if (loaded.has(id)) loaded.set(id, { id: loaded.get(id)!.id, profile: p });
		return loaded;
	};
	const apply = (obs: SubjectObservation[], loaded: Map<string, StoredProfile>, source: SubjectSource, score: boolean, window?: { start: number; minutes: number }) => {
		const result = scoreAndLearn(obs, loaded, { now, source, gaps: state.gaps, caps, counts, score, window });
		for (const [id, p] of result.profiles) {
			if (!loaded.has(id)) counts[p.kind] = (counts[p.kind] ?? 0) + 1;
			toSave.set(id, p);
			loaded.set(id, { id: loaded.get(id)?.id ?? "", profile: p });
		}
		allAnomalies.push(...result.anomalies);
		outcome.subjects += result.subjects;
	};
	const run = async (obs: SubjectObservation[], source: SubjectSource, score: boolean, window?: { start: number; minutes: number }) => apply(obs, await load(obs, source), source, score, window);

	// ---- raw windows: Edge and agents
	const raw = rawWindowFor(state.edgeUntil, now);
	if (raw) {
		if (raw.gap) addGap(state, raw.gap);
		const minutes = Math.round((raw.to - raw.from) / 60_000);
		const w = { from: raw.from, to: raw.to };
		try {
			const [rows, paths] = [await read(deps.io, edgeQuery(w)), await read(deps.io, sequenceQuery(w))];
			await run(edgeObservations(rows, paths, raw.from, minutes), "edge", true, { start: raw.from, minutes });
			sources.edge = { status: rows.length >= READ_LIMITS.edgeGroups ? "partial" : "ok", at: iso(now) };
		} catch (err) {
			sources.edge = { ...failure(err), at: iso(now) };
			addGap(state, [raw.from, raw.to]);
		}
		try {
			const rows = await read(deps.io, agentQuery(w));
			await run(agentObservations(rows, raw.from, minutes), "agents", true);
			sources.agents = { status: rows.length >= READ_LIMITS.agentTraces ? "partial" : "ok", at: iso(now) };
		} catch (err) {
			sources.agents = { ...failure(err), at: iso(now) };
		}
		state.edgeUntil = raw.to;
		outcome.windows++;
	}

	// ---- rollups: hourly
	const roll = rollupWindowFor(state.rollupUntil, now);
	if (roll) {
		try {
			const hours = rollupHours(await read(deps.io, rollupQuery(roll))).map((h) => ({ hour: h.hour, obs: rollupObservations(h.rows, h.hour) }));
			const last = hours.length ? hours[hours.length - 1].hour : null;
			// One load for every hour read: the bootstrap is four weeks of hours, not four weeks of queries.
			const loaded = await load(
				hours.flatMap((h) => h.obs),
				"rollup"
			);
			for (const h of hours) apply(h.obs, loaded, "rollup", !roll.bootstrap && h.hour === last, { start: h.hour, minutes: 60 });
			sources.rollup = { status: "ok", at: iso(now) };
			state.rollupUntil = roll.to;
		} catch (err) {
			sources.rollup = { ...failure(err), at: iso(now) };
			// An unreadable bootstrap is tried again next hour; later hours are a gap.
			if (!roll.bootstrap) {
				addGap(state, [roll.from, roll.to]);
				state.rollupUntil = roll.to;
			}
		}
		outcome.windows++;
	}

	if (toSave.size) await deps.store.saveProfiles(env, Array.from(toSave.values()).map(compact), now);
	for (const kind of Object.keys(caps) as SubjectKind[]) {
		if ((counts[kind] ?? 0) > caps[kind]) await deps.store.evict(env, kind, caps[kind]);
	}
	if (allAnomalies.length) {
		const recorded = await deps.store.recordAnomalies(env, allAnomalies, now);
		outcome.anomalies = recorded.length;
		await deps.onAnomalies(env, recorded, now).catch(() => undefined);
	}

	// ---- behaviors: hourly, from the profiles
	if (!state.patternsAt || now - state.patternsAt >= LEARN_LIMITS.patternEveryMs) {
		const kinds: SubjectKind[] = ["app", "route", "agent", "client_type", "client"];
		const profiles: Profile[] = [];
		for (const kind of kinds) for (const s of await deps.store.busiest(env, kind, kind === "client" ? LEARN_LIMITS.patternClients : caps[kind])) profiles.push(s.profile);
		await deps.store.savePatterns(env, discover(profiles, MODEL_LIMITS.patterns), now);
		state.patternsAt = now;
	}

	state.status = sources;
	await deps.store.saveState(env, state, now);
	outcome.status = outcome.windows ? "ok" : "idle";
	return outcome;
}
