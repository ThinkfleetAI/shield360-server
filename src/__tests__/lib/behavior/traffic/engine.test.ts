/**
 * @jest-environment node
 */
// SHIELD: behavior learning — deterministic tests of the engine on synthetic
// traffic: learning (seasonality, quarantine, catch-up, bounds), prediction
// calibration and abstention, anomaly scoring and its explanations, behavior
// discovery and bi-temporal labels, and one environment's run end to end
// against an in-memory store and a fake ClickHouse.

import { catchUp, compact, daysLearned, hourOfWeek, learn, newProfile, parseProfile, QUARANTINE_LIMIT, type Observation, type Profile } from "@/lib/behavior/traffic/model";
import { calibratedCoverage, conformalQuantile, predictNext, predictVolume, recordOutcome, pointFor } from "@/lib/behavior/traffic/predict";
import { scoreWindow, reliabilityOf } from "@/lib/behavior/traffic/score";
import { chainsOf, densestBlock, discover, hourOfDayMass, labelAt, labelReliability, relabel } from "@/lib/behavior/traffic/patterns";
import { anomalySentence, learningText, predictionText } from "@/lib/behavior/traffic/describe";
import { edgeObservations } from "@/lib/behavior/traffic/observe";
import { blockTargetOf, learnEnvironment, rawWindowFor, rollupWindowFor, scoreAndLearn, type AnomalyCandidate, type Env, type LearnState, type LearnStore, type StoredProfile } from "@/lib/behavior/traffic/learn";
import { READ_LIMITS } from "@/lib/behavior/traffic/sql";
import { DAY_MS, HOUR_MS, LEARNING, MODEL_LIMITS, WINDOW_MS, type SubjectKind } from "@/lib/behavior/traffic/shared";
import type { TenantIO } from "@/lib/behavior/io";

// ------------------------------------------------------------ synthetic traffic

/** mulberry32: a seeded generator, so every run sees the same traffic. */
function rng(seed: number) {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}
/** Poisson by inversion (small means) or a rounded normal (large). */
function poisson(rand: () => number, mean: number): number {
	if (mean > 50) {
		const u = Math.max(rand(), 1e-12);
		const v = rand();
		return Math.max(0, Math.round(mean + Math.sqrt(mean) * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v)));
	}
	const l = Math.exp(-mean);
	let k = 0;
	let p = 1;
	do {
		k++;
		p *= rand();
	} while (p > l);
	return k - 1;
}
/** Requests per hour for a business app: busy in working hours, quiet at night, quieter at weekends. */
const businessRate = (at: number) => {
	const d = new Date(at);
	const h = d.getUTCHours();
	const weekend = d.getUTCDay() === 0 || d.getUTCDay() === 6;
	const base = h >= 8 && h < 18 ? 600 : h >= 6 && h < 22 ? 240 : 60;
	return weekend ? base * 0.4 : base;
};
// A Monday at 00:00 UTC.
const T0 = Date.UTC(2026, 10, 2);

/** Observations for one route subject: Poisson counts, the usual networks and status mix. */
function routeWindow(rand: () => number, start: number, extra: Partial<Observation> = {}): Observation {
	const count = poisson(rand, (businessRate(start) * 10) / 60);
	const networks: Record<string, number> = {};
	for (let i = 0; i < count; i++) {
		const n = `198.51.100.${Math.floor(rand() * 4) * 10}/24`;
		networks[n] = (networks[n] ?? 0) + 1;
	}
	const errors = Math.round(count * 0.02);
	return { start, minutes: 10, count, facets: { network: networks, status: { "2xx": count - errors, "5xx": errors }, country: { US: count } }, ...extra };
}

/** A route profile trained on `days` of normal traffic, scored and learned window by window as the run does. */
function trainedRoute(days: number, seed = 7): { p: Profile; rand: () => number; end: number } {
	const rand = rng(seed);
	const p = newProfile("route", "edge|payments-api|/export", "edge", "payments-api", T0);
	let t = T0;
	const end = T0 + days * DAY_MS;
	for (; t < end; t += WINDOW_MS) {
		const o = routeWindow(rand, t);
		const pred = predictVolume(p, t, 10);
		const s = scoreWindow(p, o);
		recordOutcome(p, pred, s.point, o.count);
		learn(p, o, t + WINDOW_MS, s.quarantine);
	}
	return { p, rand, end };
}

// ------------------------------------------------------------------- learning

describe("learning", () => {
	it("learns the weekly shape: busy working hours, quiet nights", () => {
		const { p } = trainedRoute(14);
		const noon = pointFor(p, T0 + 15 * DAY_MS + 12 * HOUR_MS, 60)!;
		const night = pointFor(p, T0 + 15 * DAY_MS + 3 * HOUR_MS, 60)!;
		expect(noon.basis).toBe("seasonal");
		expect(noon.expected).toBeGreaterThan(500);
		expect(noon.expected).toBeLessThan(700);
		expect(night.expected).toBeLessThan(90);
		expect(daysLearned(p)).toBeGreaterThanOrEqual(13.9);
	});

	it("quarantines an anomalous window instead of learning it, until it persists", () => {
		const p = newProfile("app", "edge|a", "edge", "a", T0);
		for (let t = T0; t < T0 + 3 * DAY_MS; t += WINDOW_MS) learn(p, { start: t, minutes: 10, count: 10 }, t);
		const before = p.windows;
		expect(learn(p, { start: T0 + 3 * DAY_MS, minutes: 10, count: 5000 }, T0, true).learned).toBe(false);
		expect(p.windows).toBe(before);
		expect(p.quarantined).toBe(1);
		for (let i = 1; i < QUARANTINE_LIMIT - 1; i++) learn(p, { start: T0 + 3 * DAY_MS + i * WINDOW_MS, minutes: 10, count: 5000 }, T0, true);
		// The sixth window in a row is the new normal.
		expect(learn(p, { start: T0 + 4 * DAY_MS, minutes: 10, count: 5000 }, T0, true).learned).toBe(true);
	});

	it("learns silence as zero after first traffic, never inside a gap", () => {
		const p = newProfile("client", "203.0.113.0/24", "edge", "a", T0);
		learn(p, { start: T0, minutes: 10, count: 50 }, T0);
		const gap: [number, number] = [T0 + HOUR_MS, T0 + 2 * HOUR_MS];
		const learned = catchUp(p, T0 + 3 * HOUR_MS, 10, T0, (t) => t >= gap[0] && t < gap[1]);
		// 3 hours of windows after the first, less the hour that could not be read.
		expect(learned).toBe(17 - 6);
		expect(p.learnedUntil).toBe(T0 + 3 * HOUR_MS);
		expect(catchUp(newProfile("client", "x", "edge", "", T0), T0 + DAY_MS, 10, T0)).toBe(0);
	});

	it("keeps every model within its bounds", () => {
		const p = newProfile("client", "203.0.113.0/24", "edge", "a", T0);
		for (let i = 0; i < 500; i++) {
			const routes: Record<string, number> = {};
			for (let k = 0; k < 40; k++) routes[`app /r${i}-${k}`] = 1 + k;
			learn(p, { start: T0 + i * WINDOW_MS, minutes: 10, count: 100, facets: { route: routes }, sequences: [Array.from({ length: 40 }, (_, k) => `app /s${(i * 7 + k) % 300}`)] }, T0);
		}
		expect(Object.keys(p.dist.route!).length).toBeLessThanOrEqual(MODEL_LIMITS.facetValues + 1);
		expect(Object.keys(p.seq).length).toBeLessThanOrEqual(MODEL_LIMITS.transitionStates);
		for (const row of Object.values(p.seq)) expect(Object.keys(row).length).toBeLessThanOrEqual(MODEL_LIMITS.transitionsPerState + 1);
		const stored = compact(p);
		expect(JSON.stringify(stored).length).toBeLessThanOrEqual(MODEL_LIMITS.modelBytes);
		expect(parseProfile(JSON.parse(JSON.stringify(stored)))).not.toBeNull();
		expect(parseProfile({ v: 99 })).toBeNull();
	});

	it("places time by the hour of the week in UTC", () => {
		expect(hourOfWeek(T0)).toBe(24); // Monday 00:00
		expect(hourOfWeek(T0 - HOUR_MS)).toBe(23); // Sunday 23:00
	});
});

// ----------------------------------------------------------------- prediction

describe("prediction", () => {
	it("abstains with thin history, then while uncalibrated, never guessing", () => {
		expect(predictVolume(null, T0, 10)).toEqual({ status: "abstained", at: T0, reason: "unknown_subject" });
		const p = newProfile("app", "edge|a", "edge", "a", T0);
		learn(p, { start: T0, minutes: 10, count: 10 }, T0);
		expect(predictVolume(p, T0 + WINDOW_MS, 10)).toMatchObject({ status: "abstained", reason: "thin_history" });
		for (let t = T0; t < T0 + DAY_MS; t += WINDOW_MS) learn(p, { start: t, minutes: 10, count: 10 }, t);
		expect(predictVolume(p, T0 + DAY_MS, 10)).toMatchObject({ status: "abstained", reason: "uncalibrated" });
	});

	it("gives 90% intervals that hold about 90% of the time on held-out traffic", () => {
		const { p, rand, end } = trainedRoute(21);
		let inside = 0;
		let total = 0;
		for (let t = end; t < end + 7 * DAY_MS; t += WINDOW_MS) {
			const o = routeWindow(rand, t);
			const pred = predictVolume(p, t, 10);
			if (pred.status !== "ready") continue;
			total++;
			if (o.count >= pred.low && o.count <= pred.high) inside++;
			const s = scoreWindow(p, o);
			recordOutcome(p, pred, s.point, o.count);
			learn(p, o, t, s.quarantine);
		}
		expect(total).toBeGreaterThan(900);
		const coverage = inside / total;
		expect(coverage).toBeGreaterThan(0.84);
		expect(coverage).toBeLessThan(0.97);
		const last = predictVolume(p, end + 7 * DAY_MS, 10);
		expect(last.status).toBe("ready");
		if (last.status === "ready") expect(Math.abs(last.calibratedCoverage - 0.9)).toBeLessThan(0.08);
	});

	it("shrinks a short track record toward the nominal coverage", () => {
		expect(calibratedCoverage(0, 0)).toBe(0.9);
		// 3 of 3 hits does not claim 100%.
		expect(calibratedCoverage(3, 0)).toBeCloseTo((3 + 10 * 0.9) / 13);
		expect(conformalQuantile([1, 2, 3])).toBeNull();
		expect(conformalQuantile(Array.from({ length: 20 }, (_, i) => i + 1))).toBe(19);
	});

	it("predicts the likely next routes, or abstains with too few paths", () => {
		const p = newProfile("app", "edge|shop", "edge", "shop", T0);
		const paths = Array.from({ length: 30 }, (_, i) => (i % 10 === 0 ? ["/login", "/help"] : ["/login", "/dashboard", "/export"]));
		learn(p, { start: T0, minutes: 10, count: 90, sequences: paths }, T0);
		const next = predictNext(p, "/login");
		expect(next.status).toBe("ready");
		if (next.status === "ready") {
			expect(next.next[0].route).toBe("/dashboard");
			expect(next.next[0].probability).toBeGreaterThan(0.8);
		}
		expect(predictNext(p, "/export")).toMatchObject({ status: "abstained", reason: "no_transitions" });
	});
});

// -------------------------------------------------------------------- scoring

describe("anomaly scoring", () => {
	it("raises nothing while a subject is still learning", () => {
		const { p, rand, end } = trainedRoute(1);
		const s = scoreWindow(p, routeWindow(rand, end, { count: 5000 }));
		expect(s.severity).toBeNull();
		expect(s.quarantine).toBe(false);
	});

	it("leaves normal traffic alone", () => {
		const { p, rand, end } = trainedRoute(14);
		let flagged = 0;
		for (let t = end; t < end + DAY_MS; t += WINDOW_MS) {
			const s = scoreWindow(p, routeWindow(rand, t));
			if (s.severity === "warning" || s.severity === "critical") flagged++;
		}
		// A day is 144 windows: at most a stray one.
		expect(flagged).toBeLessThanOrEqual(1);
	});

	it("flags 40× the usual requests from a new network at 3 AM as critical, and explains it", () => {
		const { p, end } = trainedRoute(14);
		const at = end + 3 * HOUR_MS; // a Monday, 03:00 UTC
		const usual = pointFor(p, at, 10)!.expected;
		const count = Math.round(usual * 40);
		const s = scoreWindow(p, { start: at, minutes: 10, count, facets: { network: { "203.0.113.0/24": count }, status: { "2xx": count }, country: { US: count } } });
		expect(s.severity).toBe("critical");
		expect(s.quarantine).toBe(true);
		expect(s.factors[0].kind).toBe("volume_spike");
		expect(s.factors[0].ratio).toBeGreaterThan(30);
		const fresh = s.factors.find((f) => f.kind === "new_network");
		expect(fresh?.value).toBe("203.0.113.0/24");
		expect(fresh?.share).toBeCloseTo(1);
		expect(blockTargetOf("route", p.key, s.factors)).toBe("203.0.113.0/24");
		const sentence = anomalySentence({ subjectKind: "route", label: "payments-api /export", factors: s.factors }, "3:00 AM");
		expect(sentence).toMatch(/^payments-api \/export got \d+× its usual requests from a new network at 3:00 AM$/);
	});

	it("sees a failure shift and traffic stopping", () => {
		const { p, end } = trainedRoute(14);
		const at = end + 12 * HOUR_MS;
		const usual = Math.round(pointFor(p, at, 10)!.expected);
		const failing = scoreWindow(p, { start: at, minutes: 10, count: usual, facets: { status: { "2xx": Math.round(usual * 0.4), "5xx": Math.round(usual * 0.6) } } });
		expect(failing.factors.some((f) => f.kind === "status_shift")).toBe(true);
		const silent = scoreWindow(p, { start: at, minutes: 10, count: 0 });
		expect(silent.factors[0].kind).toBe("volume_drop");
	});

	it("judges a path against what that kind of client normally does", () => {
		const model = newProfile("client_type", "browser", "edge", "", T0);
		learn(model, { start: T0, minutes: 10, count: 1, sequences: Array.from({ length: 100 }, () => ["shop /login", "shop /dashboard", "shop /cart"]) }, T0);
		const p = newProfile("client", "203.0.113.0/24", "edge", "shop", T0);
		const odd = scoreWindow(p, { start: T0, minutes: 10, count: 10, sequences: [["shop /login", "shop /admin/export", "shop /dashboard", "shop /admin/export", "shop /login", "shop /admin/export", "shop /dashboard", "shop /admin/export", "shop /login", "shop /admin/export", "shop /dashboard", "shop /admin/export"]] }, model);
		expect(odd.factors.find((f) => f.kind === "unusual_sequence")?.value).toMatch(/→ shop \/admin\/export/);
	});

	it("loses confidence as people dismiss a subject's alarms (MemMesh reliability)", () => {
		const p = newProfile("app", "edge|a", "edge", "a", T0);
		expect(reliabilityOf(p)).toBe(1);
		p.feedback.dismissed = 1;
		expect(reliabilityOf(p)).toBeCloseTo(0.8);
		p.feedback.dismissed = 4;
		expect(reliabilityOf(p)).toBeCloseTo(0.5);
	});
});

// ---------------------------------------------------------------- behaviors

describe("behavior discovery", () => {
	it("finds a nightly batch from one network", () => {
		const p = newProfile("client", "10.2.0.0/24", "edge", "etl", T0);
		for (let t = T0; t < T0 + 7 * DAY_MS; t += WINDOW_MS) {
			const h = new Date(t).getUTCHours();
			learn(p, { start: t, minutes: 10, count: h >= 2 && h < 4 ? 300 : 0 }, t);
		}
		const block = densestBlock(hourOfDayMass(p), 4)!;
		expect(block.from).toBe(2);
		expect(block.to).toBe(4);
		const found = discover([p]);
		expect(found[0]).toMatchObject({ kind: "schedule", subjectKey: "10.2.0.0/24", detail: { kind: "schedule", fromHour: 2, toHour: 4 } });
		// Re-discovery has the same signature: refreshed, never duplicated.
		expect(discover([p])[0].signature).toBe(found[0].signature);
	});

	it("finds the path clients reliably follow", () => {
		const p = newProfile("app", "edge|shop", "edge", "shop", T0);
		learn(p, { start: T0, minutes: 10, count: 1, sequences: Array.from({ length: 50 }, () => ["/login", "/dashboard", "/export"]) }, T0);
		expect(chainsOf(p)[0].steps).toEqual(["/login", "/dashboard", "/export"]);
		expect(discover([p])[0].kind).toBe("sequence");
	});

	it("keeps label history bi-temporally: a new label closes the old one", () => {
		let h = relabel([], "expected", "2026-11-01T00:00:00.000Z", "u1");
		h = relabel(h, "unexpected", "2026-11-05T00:00:00.000Z", "u2");
		expect(h).toHaveLength(2);
		expect(h[0].to).toBe("2026-11-05T00:00:00.000Z");
		expect(labelAt(h, "2026-11-03T00:00:00.000Z")).toBe("expected");
		expect(labelAt(h, "2026-11-06T00:00:00.000Z")).toBe("unexpected");
		expect(labelAt(h, "2026-10-01T00:00:00.000Z")).toBe("unlabeled");
		expect(labelReliability(0, 0)).toBe(1);
		expect(labelReliability(0, 4)).toBe(0.5);
	});
});

// ---------------------------------------------------------------- the words

describe("plain words", () => {
	it("says how far learning has got, and abstentions as still learning", () => {
		expect(learningText({ phase: "learning", daysLearned: 2.4, targetDays: 7, windows: 1, firstSeenAt: null, lastSeenAt: null })).toBe("Learning: 2 of 7 days");
		expect(predictionText({ status: "abstained", at: 0, reason: "thin_history" })).toMatch(/^Still learning/);
	});
});

// ------------------------------------------------------------- one full run

class MemoryStore implements LearnStore {
	profilesById = new Map<string, Profile>();
	anomalies: AnomalyCandidate[] = [];
	st: LearnState = { edgeUntil: null, rollupUntil: Date.UTC(2030, 0, 1), patternsAt: Date.UTC(2030, 0, 1), gaps: [], status: {} };
	key = (k: SubjectKind, key: string) => `${k}\u0000${key}`;
	async state() {
		return structuredClone(this.st);
	}
	async saveState(_: Env, s: LearnState) {
		this.st = structuredClone(s);
	}
	async profiles(_: Env, ids: { kind: SubjectKind; key: string }[], kinds: SubjectKind[]) {
		const out = new Map<string, StoredProfile>();
		for (const [k, p] of this.profilesById) if (kinds.includes(p.kind) || ids.some((i) => this.key(i.kind, i.key) === k)) out.set(k, { id: k, profile: structuredClone(p) });
		return out;
	}
	async busiest() {
		return [];
	}
	async counts() {
		const c: Partial<Record<SubjectKind, number>> = {};
		for (const p of this.profilesById.values()) c[p.kind] = (c[p.kind] ?? 0) + 1;
		return c;
	}
	async saveProfiles(_: Env, list: Profile[]) {
		for (const p of list) this.profilesById.set(this.key(p.kind, p.key), structuredClone(p));
	}
	async evict() {
		return 0;
	}
	async recordAnomalies(_: Env, list: AnomalyCandidate[]) {
		this.anomalies.push(...list);
		return list.map((a, i) => ({ ...a, id: `a${this.anomalies.length + i}`, created: true }));
	}
	async savePatterns() {}
}

type Read = { sql: string; params: Record<string, unknown> };

function fakeIO(rowsFor: (sql: string, params: Record<string, unknown>) => Record<string, unknown>[], reads: Read[]): TenantIO {
	return {
		async read(sql, params = {}) {
			reads.push({ sql, params });
			return rowsFor(sql, params);
		},
		async readCollector() {
			throw new Error("not used");
		},
		async insert() {
			return "ok";
		},
		queries: () => reads.length,
	};
}

describe("one environment's run", () => {
	const env: Env = { databaseConfigId: "cfg1", projectId: "p1", organisationId: "o1" };

	it("learns window by window, then records a burst from a new network with its block target", async () => {
		const store = new MemoryStore();
		const reads: Read[] = [];
		const rand = rng(11);
		let attack = false;
		const io = fakeIO((sql, params) => {
			if (!sql.includes("GROUP BY app, route, network")) return [];
			const from = Number(params.from);
			const count = poisson(rand, (businessRate(from) * 10) / 60);
			const rows = [{ app: "payments-api", route: "/export", network: `198.51.100.${Math.floor(rand() * 3) * 10}/24`, client_type: "browser", country: "US", asn: "64500", method: "GET", status: "2xx", requests: count }];
			if (attack) rows.push({ app: "payments-api", route: "/export", network: "203.0.113.0/24", client_type: "unknown", country: "NL", asn: "64511", method: "GET", status: "2xx", requests: 4000 });
			return rows;
		}, reads);
		let now = T0 + WINDOW_MS + 3 * 60_000;
		const recorded: string[] = [];
		const deps = { store, io, clock: () => now, onAnomalies: async (_: Env, list: { blockTarget: string | null }[]) => void recorded.push(...list.map((a) => a.blockTarget ?? "")) };
		for (let i = 0; i < 8 * 144; i++) {
			await learnEnvironment(env, deps);
			now += WINDOW_MS;
		}
		const route = store.profilesById.get("route\u0000edge|payments-api|/export")!;
		expect(route.windows).toBeGreaterThan(8 * 144 - 5);
		expect(store.anomalies.filter((a) => a.severity === "critical")).toHaveLength(0);
		attack = true;
		await learnEnvironment(env, deps);
		const critical = store.anomalies.filter((a) => a.severity === "critical");
		expect(critical.map((a) => a.subjectKind)).toEqual(expect.arrayContaining(["route"]));
		expect(recorded).toContain("203.0.113.0/24");
		// Never more reads than the run's budget, never a raw read over its bound.
		const perRun = reads.length / (8 * 144 + 1);
		expect(perRun).toBeLessThanOrEqual(READ_LIMITS.queriesPerRun);
		for (const r of reads.filter((x) => x.sql.includes("otel_traces"))) expect(Number(r.params.to) - Number(r.params.from)).toBeLessThanOrEqual(READ_LIMITS.rawWindowMs);
	});

	it("says a source was skipped and records its window as a gap, never as silence", async () => {
		const store = new MemoryStore();
		const io = fakeIO(() => {
			throw new Error("overload: TOO_MANY_ROWS");
		}, []);
		const now = T0 + 5 * WINDOW_MS;
		const out = await learnEnvironment(env, { store, io, clock: () => now, onAnomalies: async () => undefined });
		expect(out.sources.edge).toMatchObject({ status: "skipped", reason: "too_large" });
		expect(store.st.gaps.length).toBeGreaterThan(0);
		expect(store.st.edgeUntil).not.toBeNull();
	});

	it("reads at most an hour of raw spans however long it was away, and remembers the rest as a gap", () => {
		const w = rawWindowFor(T0, T0 + DAY_MS)!;
		expect(w.to - w.from).toBe(READ_LIMITS.rawWindowMs);
		expect(w.gap).toEqual([T0, w.from]);
		const r = rollupWindowFor(null, T0 + 60 * DAY_MS)!;
		expect(r.bootstrap).toBe(true);
		expect(r.to - r.from).toBeLessThanOrEqual(READ_LIMITS.rollupDays * DAY_MS);
	});

	it("admits no newcomer past a kind's cap unless it is busy", () => {
		const obs = edgeObservations([{ app: "a", route: "/", network: "203.0.113.0/24", client_type: "bot", country: "", asn: "", method: "GET", status: "2xx", requests: 2 }], [], T0, 10);
		const result = scoreAndLearn(obs, new Map(), { now: T0, source: "edge", gaps: [], caps: { client: 0 }, counts: { client: 0 }, score: true });
		expect(Array.from(result.profiles.values()).some((p) => p.kind === "client")).toBe(false);
	});
});

it("keeps the learning thresholds honest", () => {
	expect(LEARNING.minDaysForAnomalies).toBeGreaterThanOrEqual(2);
	expect(LEARNING.coverage).toBe(0.9);
});
