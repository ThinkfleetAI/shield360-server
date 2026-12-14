import { daysLearned, facetTotal, OTHER, shares, type Profile } from "@/lib/behavior/traffic/model";
import { LEARNING, type Facet, type PatternDetail, type PatternKind, type PatternLabel } from "@/lib/behavior/traffic/shared";

// SHIELD: behavior learning — behavior discovery: recurring patterns found in
// the learned profiles, shown so people can say "that is normal" or "that is
// not". MemMesh's behavior mining, with detectors for traffic:
//
//   schedule   most of a subject's traffic falls in one block of at most four
//              hours of the day ("nightly batch from 10.2.0.0/24, 02:00–04:00")
//              (MemMesh time_of_day / recurring_event)
//   source     one network, country or kind of client sends most of a route's
//              traffic ("/export is mostly called by 10.2.0.0/24")
//              (entity_preference)
//   sequence   a chain an app's clients reliably follow ("login → dashboard →
//              export") (entity_bundle / motif mining)
//   toolchain  the same for an agent's tools
//
// Each discovery has a signature, so a re-run refreshes it instead of adding a
// copy (MemMesh consolidation), a structural confidence from its own numbers,
// and a reliability from people's labels: (4 + expected) ÷ (4 + expected +
// unexpected) per subject. Labels are bi-temporal: a label is recorded with
// when it was given (record time) and applies from the behavior's validFrom
// (event time); a new label closes the old one, which stays in its history.

export type Discovery = {
	signature: string;
	kind: PatternKind;
	subjectKind: Profile["kind"];
	subjectKey: string;
	app: string;
	detail: PatternDetail;
	/** How much evidence: days for a schedule, events for a source, transitions for a chain. */
	support: number;
	/** 0..1 from its own numbers. */
	confidence: number;
};

export const DISCOVERY = {
	scheduleShare: 0.7,
	scheduleMaxHours: 4,
	scheduleMinDays: 3,
	sourceShare: 0.6,
	sequenceStep: 0.6,
	sequenceMinTransitions: 30,
	maxSteps: 4,
} as const;

/** Hour-of-day mass of a profile: the learned rate summed across weekdays. */
export function hourOfDayMass(p: Profile): number[] {
	const mass = new Array(24).fill(0);
	p.slots.mean.forEach((v, slot) => {
		if (p.slots.n[slot]) mass[slot % 24] += Math.max(0, v);
	});
	return mass;
}

/** The densest block of at most `maxHours` consecutive hours (wrapping midnight). */
export function densestBlock(mass: number[], maxHours: number): { from: number; to: number; share: number } | null {
	const total = mass.reduce((s, v) => s + v, 0);
	if (!(total > 0)) return null;
	let best = { from: 0, to: 0, share: 0 };
	for (let len = 1; len <= maxHours; len++) {
		for (let start = 0; start < 24; start++) {
			let sum = 0;
			for (let k = 0; k < len; k++) sum += mass[(start + k) % 24];
			const share = sum / total;
			// A shorter block wins unless a longer one adds real share.
			if (share > best.share + 0.05) best = { from: start, to: (start + len) % 24, share };
		}
	}
	return best.share > 0 ? best : null;
}

function scheduleOf(p: Profile): Discovery | null {
	if (p.kind !== "client" && p.kind !== "route" && p.kind !== "agent") return null;
	const days = daysLearned(p);
	if (days < DISCOVERY.scheduleMinDays) return null;
	const block = densestBlock(hourOfDayMass(p), DISCOVERY.scheduleMaxHours);
	if (!block || block.share < DISCOVERY.scheduleShare) return null;
	return {
		signature: `schedule|${p.kind}|${p.key}|${block.from}-${block.to}`,
		kind: "schedule",
		subjectKind: p.kind,
		subjectKey: p.key,
		app: p.app,
		detail: { kind: "schedule", fromHour: block.from, toHour: block.to, share: block.share, days: Math.floor(days) },
		support: Math.floor(days),
		confidence: block.share * Math.min(1, days / LEARNING.targetDays),
	};
}

function sourcesOf(p: Profile): Discovery[] {
	if (p.kind !== "route" && p.kind !== "app") return [];
	const out: Discovery[] = [];
	for (const facet of ["network", "country", "client_type"] as Facet[]) {
		const total = facetTotal(p.dist[facet]);
		if (total < LEARNING.minEventsForNovelty) continue;
		const top = shares(p.dist[facet]).find((s) => s.value !== OTHER && s.value !== "(none)");
		if (!top || top.share < DISCOVERY.sourceShare) continue;
		out.push({
			signature: `source|${p.kind}|${p.key}|${facet}|${top.value}`,
			kind: "source",
			subjectKind: p.kind,
			subjectKey: p.key,
			app: p.app,
			detail: { kind: "source", facet, value: top.value, share: top.share },
			support: Math.round(total),
			confidence: top.share * Math.min(1, total / (LEARNING.minEventsForNovelty * 5)),
		});
	}
	return out;
}

/** Chains whose every step follows the last with probability ≥ DISCOVERY.sequenceStep. */
export function chainsOf(p: Profile): { steps: string[]; probability: number; transitions: number }[] {
	const out: { steps: string[]; probability: number; transitions: number }[] = [];
	const best = (from: string) => {
		const row = p.seq[from];
		if (!row) return null;
		const total = Object.values(row).reduce((s, c) => s + c, 0);
		if (total < DISCOVERY.sequenceMinTransitions) return null;
		const [to, c] = Object.entries(row)
			.filter(([k]) => k !== OTHER)
			.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0] ?? ["", 0];
		return to && c / total >= DISCOVERY.sequenceStep ? { to, p: c / total, total } : null;
	};
	const targets = new Set(Object.values(p.seq).flatMap((row) => Object.keys(row)));
	for (const start of Object.keys(p.seq).sort()) {
		const first = best(start);
		if (!first) continue;
		// Start where a chain starts, not in its middle: a state something else leads to reliably is skipped.
		if (targets.has(start) && Object.keys(p.seq).some((from) => from !== start && best(from)?.to === start)) continue;
		const steps = [start, first.to];
		let probability = first.p;
		let transitions = first.total;
		while (steps.length < DISCOVERY.maxSteps) {
			const next = best(steps[steps.length - 1]);
			if (!next || steps.includes(next.to)) break;
			steps.push(next.to);
			probability *= next.p;
			transitions = Math.min(transitions, next.total);
		}
		out.push({ steps, probability, transitions });
	}
	return out;
}

function sequencesOf(p: Profile): Discovery[] {
	if (p.kind !== "app" && p.kind !== "agent" && p.kind !== "client_type") return [];
	const kind: PatternKind = p.kind === "agent" ? "toolchain" : "sequence";
	return chainsOf(p)
		.filter((c) => c.steps.length >= 2)
		.map((c) => ({
			signature: `${kind}|${p.kind}|${p.key}|${c.steps.join(">")}`,
			kind,
			subjectKind: p.kind,
			subjectKey: p.key,
			app: p.app,
			detail: { kind, steps: c.steps, probability: c.probability, transitions: c.transitions } as PatternDetail,
			support: c.transitions,
			confidence: c.probability,
		}));
}

/** Every behavior the profiles show now, strongest first. */
export function discover(profiles: Profile[], limit = 100): Discovery[] {
	const all: Discovery[] = [];
	for (const p of profiles) {
		const s = scheduleOf(p);
		if (s) all.push(s);
		all.push(...sourcesOf(p), ...sequencesOf(p));
	}
	const seen = new Set<string>();
	return all
		.filter((d) => (seen.has(d.signature) ? false : (seen.add(d.signature), true)))
		.sort((a, b) => b.confidence - a.confidence || a.signature.localeCompare(b.signature))
		.slice(0, limit);
}

/** MemMesh's Beta reliability over labels: (4 + expected) ÷ (4 + expected + unexpected). */
export function labelReliability(expected: number, unexpected: number): number {
	return (4 + expected) / (4 + expected + unexpected);
}

export type LabelEntry = { label: PatternLabel; from: string; to: string | null; by: string | null };

/**
 * A new label: the open entry is closed at `at` and the new one opens there,
 * so the history answers "what did we believe about this behavior on day X".
 */
export function relabel(history: LabelEntry[], label: PatternLabel, at: string, by: string | null, keep = 10): LabelEntry[] {
	const closed = history.map((h) => (h.to === null ? { ...h, to: at } : h));
	return [...closed, { label, from: at, to: null, by }].slice(-keep);
}

/** The label in force at a moment (record time). */
export function labelAt(history: LabelEntry[], at: string): PatternLabel {
	const t = Date.parse(at);
	const hit = [...history].reverse().find((h) => Date.parse(h.from) <= t && (h.to === null || Date.parse(h.to) > t));
	return hit?.label ?? "unlabeled";
}
