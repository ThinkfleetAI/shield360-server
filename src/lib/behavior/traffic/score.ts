import { daysLearned, facetTotal, OTHER, shares, type Observation, type Profile } from "@/lib/behavior/traffic/model";
import { pointFor, transitionProbability, type PointEstimate } from "@/lib/behavior/traffic/predict";
import { LEARNING, type AnomalyFactor, type AnomalySeverity, type Facet, type FactorKind } from "@/lib/behavior/traffic/shared";

// SHIELD: behavior learning — how unusual one window is for one subject, and
// why. Pure and deterministic.
//
// Each factor is one plain reason, weighted 0..1 by a logistic of how far the
// window is from what the profile learned:
//
//   volume_spike / volume_drop   the count against the learned rate for that
//                                hour of week: z = (actual − expected) ÷
//                                √(expected + seasonal variance + 1), with the
//                                spread floored at 10% of expected. A change
//                                smaller than MIN_DELTA is never news. Drops
//                                only for apps and routes (traffic stopping).
//   new_network, new_country,    the share of the window from values the
//   new_client_type, new_route,  profile never kept, against the share its
//   new_tool                     long tail ("_other") already takes: a route
//                                that always sees new networks is not
//                                surprised by one more
//   status_shift                 the failed share (4xx, 5xx) against the
//                                learned share, as a binomial z
//   unusual_sequence             transitions the Markov model gives under 1%
//
// score = 1 − Π(1 − weight): any strong factor makes it high, several weak
// ones add up. confidence = score × maturity × reliability, where maturity
// grows with the days learned and reliability is MemMesh's Beta posterior over
// people's feedback on this subject: (4 + confirmed) ÷ (4 + confirmed +
// dismissed). A subject people keep marking expected loses confidence, so it
// cannot keep paging anyone or act by itself.
//
// Below LEARNING.minDaysForAnomalies days the volume factors abstain; below
// LEARNING.minEventsForNovelty events a facet cannot call a value new.

export const RELIABILITY_PRIOR = 4;
/** Below this the window is not recorded as an anomaly at all. */
export const RECORD_SCORE = 0.6;
/** At or above this the window is quarantined from learning. */
export const QUARANTINE_SCORE = 0.8;
export const MIN_DELTA = 10;
export const Z_CENTER = 4;
/** A transition this unlikely counts as unusual. */
export const RARE_TRANSITION = 0.05;
/** Kinds that come and go: their volume is judged against their active rate, not the hour of week. */
export const SPORADIC_KINDS = new Set(["client", "agent", "client_type"]);
/** Active windows before a sporadic subject's volume is judged. */
export const MIN_ACTIVE_WINDOWS = 12;

const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));
const clamp01 = (x: number) => Math.max(0, Math.min(1, x));

export type WindowScore = {
	score: number;
	confidence: number;
	severity: AnomalySeverity | null;
	factors: AnomalyFactor[];
	quarantine: boolean;
	point: PointEstimate;
	maturity: number;
	reliability: number;
};

export const reliabilityOf = (p: Pick<Profile, "feedback">) => (RELIABILITY_PRIOR + p.feedback.confirmed) / (RELIABILITY_PRIOR + p.feedback.confirmed + p.feedback.dismissed);

/** 0 below the minimum days, then rising to 1 at the target days. */
export function maturityOf(p: Profile): number {
	const days = daysLearned(p);
	if (days < LEARNING.minDaysForAnomalies) return 0;
	return clamp01(0.5 + (0.5 * (days - LEARNING.minDaysForAnomalies)) / Math.max(1, LEARNING.targetDays - LEARNING.minDaysForAnomalies));
}

export function volumeFactor(p: Profile, o: Observation, point: PointEstimate): AnomalyFactor | null {
	if (!point || daysLearned(p) < LEARNING.minDaysForAnomalies) return null;
	let expected = point.expected;
	let spread = point.spread;
	if (SPORADIC_KINDS.has(p.kind)) {
		// A client that is usually quiet at 3 AM but sends in bursts is judged by its bursts.
		if (p.active.n < MIN_ACTIVE_WINDOWS || o.count <= 0) return null;
		const k = o.minutes / 60;
		expected = Math.max(expected, p.active.mean * k);
		spread = Math.max(spread, Math.sqrt(p.active.variance) * k);
	}
	spread = Math.max(spread, expected * 0.1);
	const sigma = Math.sqrt(expected + spread * spread + 1);
	const delta = o.count - expected;
	const z = delta / sigma;
	const ratio = o.count / Math.max(expected, 0.5);
	if (delta >= Math.max(MIN_DELTA, expected * 0.5)) return { kind: "volume_spike", weight: sigmoid(z - Z_CENTER), observed: o.count, expected, ratio };
	const dropsMatter = p.kind === "app" || p.kind === "route";
	if (dropsMatter && expected >= 2 * MIN_DELTA && -delta >= Math.max(MIN_DELTA, expected * 0.5)) return { kind: "volume_drop", weight: sigmoid(-z - Z_CENTER), observed: o.count, expected, ratio };
	return null;
}

const NOVELTY_KIND: Partial<Record<Facet, FactorKind>> = { network: "new_network", country: "new_country", client_type: "new_client_type", route: "new_route", tool: "new_tool", destination: "new_destination" };

export function noveltyFactor(p: Profile, o: Observation, facet: Facet): AnomalyFactor | null {
	const kind = NOVELTY_KIND[facet];
	const counts = o.facets?.[facet];
	const learned = p.dist[facet];
	if (!kind || !counts || facetTotal(learned) < LEARNING.minEventsForNovelty || o.count <= 0) return null;
	let novelCount = 0;
	let top = "";
	let topCount = 0;
	for (const [value, count] of Object.entries(counts)) {
		const k = value === "" ? "(none)" : value.slice(0, 128);
		if (learned![k] !== undefined) continue;
		novelCount += count;
		if (count > topCount) {
			top = k;
			topCount = count;
		}
	}
	if (!novelCount) return null;
	const share = novelCount / Math.max(o.count, 1);
	const tail = shares(learned).find((s) => s.value === OTHER)?.share ?? 0;
	const expectedNovel = Math.max(tail * 2, 0.1);
	// Small traffic from somewhere new is not news: the weight grows with the count.
	const weight = sigmoid((share - expectedNovel) / 0.08) * clamp01(novelCount / 50);
	return weight > 0.01 ? { kind, weight, value: top, share, learnedShare: tail, observed: novelCount } : null;
}

const FAILED = (status: string) => status === "4xx" || status === "5xx" || status === "error";

export function statusFactor(p: Profile, o: Observation): AnomalyFactor | null {
	const counts = o.facets?.status;
	const learned = p.dist.status;
	const total = counts ? Object.values(counts).reduce((s, c) => s + c, 0) : 0;
	if (!counts || total < 50 || facetTotal(learned) < LEARNING.minEventsForNovelty) return null;
	const failed = Object.entries(counts).reduce((s, [k, c]) => s + (FAILED(k) ? c : 0), 0);
	const share = failed / total;
	const learnedShare = shares(learned)
		.filter((s) => FAILED(s.value))
		.reduce((s, x) => s + x.share, 0);
	if (share - learnedShare < 0.1) return null;
	const p0 = clamp01(Math.max(learnedShare, 0.005));
	const z = (share - p0) / Math.sqrt((p0 * (1 - p0)) / total + 1e-4);
	return { kind: "status_shift", weight: sigmoid(z - Z_CENTER), share, learnedShare, observed: failed };
}

/** Against the transition model `model` (an app's or a kind of client's). */
export function sequenceFactor(model: Profile | null, sequences: string[][] | undefined): AnomalyFactor | null {
	if (!model || !sequences?.length) return null;
	let judged = 0;
	let rare = 0;
	let worst: { p: number; value: string } | null = null;
	for (const seq of sequences) {
		for (let i = 1; i < seq.length; i++) {
			const p = transitionProbability(model, seq[i - 1], seq[i]);
			if (p === null) continue;
			judged++;
			if (p < RARE_TRANSITION) {
				rare++;
				if (!worst || p < worst.p) worst = { p, value: `${seq[i - 1]} → ${seq[i]}` };
			}
		}
	}
	if (judged < 5 || rare < 3) return null;
	const share = rare / judged;
	return { kind: "unusual_sequence", weight: sigmoid((share - 0.3) / 0.08) * clamp01(rare / 10), share, observed: rare, value: worst?.value };
}

function severityOf(score: number, confidence: number): AnomalySeverity | null {
	if (score < RECORD_SCORE) return null;
	if (score >= 0.95 && confidence >= 0.75) return "critical";
	if (score >= 0.8) return "warning";
	return "info";
}

/**
 * Scores one window for one subject against its profile *before* the window
 * is learned. `sequenceModel`: the transition model the window's sequences
 * are judged against (none for subjects without one).
 */
export function scoreWindow(p: Profile, o: Observation, sequenceModel: Profile | null = null): WindowScore {
	const point = pointFor(p, o.start, o.minutes);
	const factors: AnomalyFactor[] = [];
	const add = (f: AnomalyFactor | null) => f && f.weight > 0.01 && factors.push(f);
	add(volumeFactor(p, o, point));
	for (const facet of ["network", "country", "client_type", "route", "tool"] as const) add(noveltyFactor(p, o, facet));
	add(statusFactor(p, o));
	add(sequenceFactor(sequenceModel, o.sequences));
	factors.sort((a, b) => b.weight - a.weight);
	// Novelty without a volume change is only half the story for a client:
	// a quiet new visitor is normal; a busy one is not.
	const score = 1 - factors.reduce((prod, f) => prod * (1 - f.weight), 1);
	const maturity = factors.some((f) => f.kind === "volume_spike" || f.kind === "volume_drop") ? maturityOf(p) : Math.max(maturityOf(p), daysLearned(p) >= 1 ? 0.5 : 0);
	const reliability = reliabilityOf(p);
	const confidence = clamp01(score * maturity * reliability);
	// Still learning: nothing is raised and nothing is kept out of the profile.
	const judged = maturity > 0;
	return { score, confidence, severity: judged ? severityOf(score, confidence) : null, factors, quarantine: judged && score >= QUARANTINE_SCORE, point, maturity, reliability };
}
