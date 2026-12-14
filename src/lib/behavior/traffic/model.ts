import { DAY_MS, HOUR_MS, HOURS_PER_WEEK, MODEL_LIMITS, type Facet, type SubjectKind, type SubjectSource } from "@/lib/behavior/traffic/shared";

// SHIELD: behavior learning — one subject's learned profile and how an
// observation changes it. Pure and deterministic: the same observations in
// the same order make the same profile, so tests replay synthetic traffic.
//
// A profile (MemMesh's subject profile, for traffic) holds:
//
//   seasonality   per hour of the week (UTC), a running mean and variance of
//                 the subject's rate in events per hour. Each slot forgets at
//                 least every MODEL_LIMITS.slotMemory observations, so a
//                 behavior that changes is learned again within weeks.
//   distributions per facet (status class, method, country, network owner,
//                 kind of client, route, network, tool, model), decayed
//                 weights of the heaviest values; the rest fold into "_other"
//   transitions   for apps, client kinds and agents: a first-order Markov
//                 model of what follows what (route after route, tool after
//                 tool), bounded to the busiest states
//   calibration   the last normalized residuals of its own predictions, and
//                 how often they fell inside the interval (predict.ts)
//   feedback      windows people confirmed as abnormal and marked expected,
//                 the reliability prior of every confidence (score.ts)
//
// Observations are aggregates (counts per value), never request contents. A
// window that scored as anomalous is *quarantined* — counted, but kept out of
// the profile so an attack does not teach the engine that it is normal
// (MemMesh validate.rs) — unless a person marks it expected, or it persists
// long enough to be the new normal (QUARANTINE_LIMIT windows in a row).

export const MODEL_VERSION = 1;
export const OTHER = "_other";
/** Consecutive anomalous windows after which the new level is learned anyway. */
export const QUARANTINE_LIMIT = 6;
/** Distribution weights decay by this per learned window (~ a week's half-life at 10-minute windows). */
export const FACET_DECAY = 0.9993;

export type Slots = { mean: number[]; variance: number[]; n: number[] };

export type Profile = {
	v: number;
	kind: SubjectKind;
	key: string;
	source: SubjectSource;
	app: string;
	/** Event time: first and last window with traffic. */
	firstAt: number;
	lastAt: number;
	/** Record time: when the profile last learned. */
	learnedAt: number;
	/** Event time: the end of the last window learned, with traffic or without. */
	learnedUntil: number;
	windows: number;
	quarantined: number;
	/** Consecutive quarantined windows. */
	quarantineRun: number;
	/** Decayed events, for ranking and eviction. */
	volume: number;
	slots: Slots;
	/**
	 * The rate in windows the subject was active in (count > 0), whatever the
	 * hour: the baseline for subjects that come and go (clients, agents), whose
	 * hour-of-week mean is mostly zeros.
	 */
	active: { mean: number; variance: number; n: number };
	dist: Partial<Record<Facet, Record<string, number>>>;
	seq: Record<string, Record<string, number>>;
	cal: { residuals: number[]; hits: number; misses: number };
	feedback: { confirmed: number; dismissed: number };
	/** [start, actual, expected, low, high]; -1 where no prediction was made. */
	recent: [number, number, number, number, number][];
};

/** What one window says about one subject. */
export type Observation = {
	start: number;
	/** Window length; an hourly rollup row is 60. */
	minutes: number;
	count: number;
	facets?: Partial<Record<Facet, Record<string, number>>>;
	/** Sequences seen (route paths of clients, tool chains of agent runs). */
	sequences?: string[][];
};

export function emptySlots(): Slots {
	return { mean: new Array(HOURS_PER_WEEK).fill(0), variance: new Array(HOURS_PER_WEEK).fill(0), n: new Array(HOURS_PER_WEEK).fill(0) };
}

export function newProfile(kind: SubjectKind, key: string, source: SubjectSource, app: string, now: number): Profile {
	return {
		v: MODEL_VERSION,
		kind,
		key: key.slice(0, MODEL_LIMITS.keyLength),
		source,
		app: app.slice(0, MODEL_LIMITS.keyLength),
		firstAt: 0,
		lastAt: 0,
		learnedAt: now,
		learnedUntil: 0,
		windows: 0,
		quarantined: 0,
		quarantineRun: 0,
		volume: 0,
		slots: emptySlots(),
		active: { mean: 0, variance: 0, n: 0 },
		dist: {},
		seq: {},
		cal: { residuals: [], hits: 0, misses: 0 },
		feedback: { confirmed: 0, dismissed: 0 },
		recent: [],
	};
}

/** The hour of the week (UTC) a time falls in, Sunday 00:00 first. */
export const hourOfWeek = (at: number) => {
	const d = new Date(at);
	return d.getUTCDay() * 24 + d.getUTCHours();
};

/** Days between the first and last window the subject was seen in (0 before any traffic). */
export const daysLearned = (p: Profile) => (p.firstAt > 0 ? Math.max(0, (Math.max(p.lastAt, p.learnedUntil) - p.firstAt) / DAY_MS) : 0);

/** The rate an observation stands for, in events per hour. */
export const hourlyRate = (o: Pick<Observation, "count" | "minutes">) => (o.minutes > 0 ? (o.count * 60) / o.minutes : 0);

function learnSlot(slots: Slots, slot: number, value: number) {
	const n = Math.min(slots.n[slot] + 1, MODEL_LIMITS.slotMemory);
	const alpha = 1 / n;
	const delta = value - slots.mean[slot];
	slots.mean[slot] += alpha * delta;
	// Exponentially weighted variance (West): stable, and forgets like the mean.
	slots.variance[slot] = (1 - alpha) * (slots.variance[slot] + alpha * delta * delta);
	slots.n[slot] = Math.min(slots.n[slot] + 1, 1_000_000);
}

/** Active windows the active rate forgets over. */
export const ACTIVE_MEMORY = 96;

function learnActive(a: Profile["active"], value: number) {
	const n = Math.min(a.n + 1, ACTIVE_MEMORY);
	const alpha = 1 / n;
	const delta = value - a.mean;
	a.mean += alpha * delta;
	a.variance = (1 - alpha) * (a.variance + alpha * delta * delta);
	a.n = Math.min(a.n + 1, 1_000_000);
}

function trimFacet(weights: Record<string, number>, facet?: Facet) {
	const entries = Object.entries(weights).filter(([k, w]) => k !== OTHER && w > 1e-6);
	const other = weights[OTHER] ?? 0;
	entries.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
	const cap = facet === "destination" ? MODEL_LIMITS.destinationValues : MODEL_LIMITS.facetValues;
	const kept = entries.slice(0, cap);
	const dropped = entries.slice(cap).reduce((s, [, w]) => s + w, 0);
	const out: Record<string, number> = Object.fromEntries(kept);
	if (other + dropped > 1e-6) out[OTHER] = other + dropped;
	return out;
}

export function learnFacets(p: Profile, facets: Observation["facets"]) {
	for (const facet of Object.keys(p.dist) as Facet[]) {
		const w = p.dist[facet]!;
		for (const k of Object.keys(w)) w[k] *= FACET_DECAY;
	}
	if (!facets) return;
	for (const [facet, counts] of Object.entries(facets) as [Facet, Record<string, number>][]) {
		const w = (p.dist[facet] ??= {});
		for (const [value, count] of Object.entries(counts)) {
			if (!(count > 0)) continue;
			const k = value === "" ? "(none)" : value.slice(0, 128);
			w[k] = (w[k] ?? 0) + count;
		}
		p.dist[facet] = trimFacet(w, facet);
	}
}

export function learnSequences(p: Profile, sequences: string[][] | undefined) {
	if (!sequences?.length) return;
	for (const seq of sequences) {
		for (let i = 1; i < seq.length; i++) {
			const from = seq[i - 1].slice(0, 160);
			const to = seq[i].slice(0, 160);
			if (!from || !to) continue;
			const row = (p.seq[from] ??= {});
			row[to] = (row[to] ?? 0) + 1;
		}
	}
	// Busiest next-states per state, busiest states overall.
	const states = Object.entries(p.seq).map(([from, row]) => {
		const next = Object.entries(row).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
		const kept = next.slice(0, MODEL_LIMITS.transitionsPerState);
		const dropped = next.slice(MODEL_LIMITS.transitionsPerState).reduce((s, [, c]) => s + c, 0);
		const out: Record<string, number> = Object.fromEntries(kept);
		if (dropped > 0) out[OTHER] = (out[OTHER] ?? 0) + dropped;
		return [from, out, Object.values(out).reduce((s, c) => s + c, 0)] as const;
	});
	states.sort((a, b) => b[2] - a[2] || a[0].localeCompare(b[0]));
	p.seq = Object.fromEntries(states.slice(0, MODEL_LIMITS.transitionStates).map(([from, row]) => [from, row]));
}

/**
 * Folds one window into the profile. `quarantine`: the window scored as
 * anomalous — its volume and values are kept out (but counted), unless the
 * run of anomalous windows is long enough to be the new normal.
 */
export function learn(p: Profile, o: Observation, now: number, quarantine = false): { learned: boolean } {
	if (o.count > 0) {
		if (!p.firstAt || o.start < p.firstAt) p.firstAt = o.start;
		p.lastAt = Math.max(p.lastAt, o.start + o.minutes * 60_000);
	}
	p.learnedAt = now;
	p.learnedUntil = Math.max(p.learnedUntil, o.start + o.minutes * 60_000);
	if (quarantine) {
		p.quarantined++;
		p.quarantineRun++;
		if (p.quarantineRun < QUARANTINE_LIMIT) return { learned: false };
		// Persistent: the new level is learned, and the run starts over.
		p.quarantineRun = 0;
	} else if (o.count > 0) p.quarantineRun = 0;
	p.windows++;
	p.volume = p.volume * FACET_DECAY + o.count;
	learnSlot(p.slots, hourOfWeek(o.start), hourlyRate(o));
	if (o.count > 0) learnActive(p.active, hourlyRate(o));
	learnFacets(p, o.facets);
	learnSequences(p, o.sequences);
	return { learned: true };
}

/** Zero windows a catch-up may learn at once: a week of 10-minute windows. */
export const MAX_CATCHUP_WINDOWS = 1008;

/**
 * Learns the windows a subject was silent in, up to `until`: a subject that
 * sent nothing sent zero, and its quiet hours are part of its shape. Only after
 * its first traffic, and never for a window the engine could not read
 * (`isGap`): unknown is not zero.
 */
export function catchUp(p: Profile, until: number, minutes: number, now: number, isGap: (start: number) => boolean = () => false): number {
	if (!p.firstAt || !p.learnedUntil) return 0;
	const step = minutes * 60_000;
	let t = p.learnedUntil;
	if ((until - t) / step > MAX_CATCHUP_WINDOWS) t = until - MAX_CATCHUP_WINDOWS * step;
	let learned = 0;
	for (; t + step <= until; t += step) {
		if (isGap(t)) continue;
		learn(p, { start: t, minutes, count: 0 }, now);
		learned++;
	}
	p.learnedUntil = Math.max(p.learnedUntil, until);
	return learned;
}

/** Keeps the predicted-versus-actual record to a day. */
export function remember(p: Profile, row: Profile["recent"][number]) {
	const at = row[0];
	p.recent = [...p.recent.filter((r) => r[0] !== at), row].sort((a, b) => a[0] - b[0]).slice(-MODEL_LIMITS.recentWindows);
}

/** A weight share of each kept value in a facet (OTHER included), heaviest first. */
export function shares(weights: Record<string, number> | undefined): { value: string; share: number }[] {
	if (!weights) return [];
	const total = Object.values(weights).reduce((s, w) => s + w, 0);
	if (!(total > 0)) return [];
	return Object.entries(weights)
		.map(([value, w]) => ({ value, share: w / total }))
		.sort((a, b) => b.share - a.share || a.value.localeCompare(b.value));
}

export const facetTotal = (weights: Record<string, number> | undefined) => (weights ? Object.values(weights).reduce((s, w) => s + w, 0) : 0);

const round = (n: number, digits = 4) => {
	const f = 10 ** digits;
	return Math.round(n * f) / f;
};

/** The profile as stored: numbers rounded, trimmed until it fits MODEL_LIMITS.modelBytes. */
export function compact(p: Profile): Profile {
	const out: Profile = {
		...p,
		volume: round(p.volume, 2),
		slots: { mean: p.slots.mean.map((v) => round(v, 3)), variance: p.slots.variance.map((v) => round(v, 3)), n: [...p.slots.n] },
		cal: { ...p.cal, residuals: p.cal.residuals.slice(-MODEL_LIMITS.residuals).map((r) => round(r, 3)) },
		recent: p.recent.slice(-MODEL_LIMITS.recentWindows).map((r) => [r[0], round(r[1], 2), round(r[2], 2), round(r[3], 2), round(r[4], 2)] as Profile["recent"][number]),
	};
	for (const [facet, w] of Object.entries(out.dist) as [Facet, Record<string, number>][]) out.dist[facet] = Object.fromEntries(Object.entries(w).map(([k, v]) => [k, round(v, 3)]));
	let size = JSON.stringify(out).length;
	// Trim in order of least value: old recent windows, then transitions, then facets.
	while (size > MODEL_LIMITS.modelBytes && out.recent.length > 12) {
		out.recent = out.recent.slice(Math.floor(out.recent.length / 2));
		size = JSON.stringify(out).length;
	}
	while (size > MODEL_LIMITS.modelBytes && Object.keys(out.seq).length) {
		const keys = Object.keys(out.seq);
		out.seq = Object.fromEntries(keys.slice(0, Math.floor(keys.length / 2)).map((k) => [k, out.seq[k]]));
		size = JSON.stringify(out).length;
	}
	while (size > MODEL_LIMITS.modelBytes && Object.keys(out.dist).length) {
		const facet = (Object.keys(out.dist) as Facet[]).sort((a, b) => JSON.stringify(out.dist[b]).length - JSON.stringify(out.dist[a]).length)[0];
		delete out.dist[facet];
		size = JSON.stringify(out).length;
	}
	return out;
}

const isNumArray = (v: unknown, len?: number): v is number[] => Array.isArray(v) && (len === undefined || v.length === len) && v.every((x) => typeof x === "number" && Number.isFinite(x));

/** A stored profile, checked; null when it is not one this version can read (it is then learned again). */
export function parseProfile(raw: unknown): Profile | null {
	if (!raw || typeof raw !== "object") return null;
	const p = raw as Profile;
	if (p.v !== MODEL_VERSION || typeof p.key !== "string" || typeof p.kind !== "string") return null;
	if (!p.slots || !isNumArray(p.slots.mean, HOURS_PER_WEEK) || !isNumArray(p.slots.variance, HOURS_PER_WEEK) || !isNumArray(p.slots.n, HOURS_PER_WEEK)) return null;
	if (!p.cal || !isNumArray(p.cal.residuals) || !Array.isArray(p.recent)) return null;
	return { ...p, active: p.active ?? { mean: 0, variance: 0, n: 0 }, learnedUntil: typeof p.learnedUntil === "number" ? p.learnedUntil : p.lastAt, dist: p.dist ?? {}, seq: p.seq ?? {}, feedback: p.feedback ?? { confirmed: 0, dismissed: 0 } };
}

/** Learned hourly rates per hour of week (0 where nothing was learned). */
export const hourOfWeekRates = (p: Profile) => p.slots.mean.map((v, i) => (p.slots.n[i] ? round(v, 2) : 0));

/** Hours of the day (UTC) for an hour-of-week slot. */
export const hourOfDay = (slot: number) => slot % 24;

export { HOUR_MS };
