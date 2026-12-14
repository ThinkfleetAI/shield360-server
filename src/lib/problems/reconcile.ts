import type { GroupedProblem } from "@/lib/problems/group";
import { PROBLEM_LIMITS, signalKey, type ProblemSignal } from "@/lib/problems/shared";

// SHIELD: problems — what one grouping run changes, decided without a
// database so it can be tested. Running it twice over the same signals
// updates the same problems and creates none: that is what makes the job
// idempotent.
//
//   match    A grouped problem continues the open problem it shares the most
//            signals with (oldest first on a tie); failing that, the open
//            problem with the same root. Each open problem continues at most
//            one grouped problem.
//   create   A grouped problem that continues none.
//   close    An open problem nothing continued, whose last signal is older
//            than closeAfterMs. One seen more recently waits: its signals may
//            be between reads.
//
// Signals of a continued problem are merged: the ones it had stay (capped),
// so a signal that stopped is still in its history.

export type StoredOpenProblem = { id: string; rootNode: string; signals: ProblemSignal[]; lastSignalAt: number; startedAt: number };

export type ReconcilePlan = {
	create: GroupedProblem[];
	update: { id: string; problem: GroupedProblem; signals: ProblemSignal[]; startedAt: number }[];
	close: string[];
};

export function mergeSignals(before: ProblemSignal[], now: ProblemSignal[]): ProblemSignal[] {
	const byKey = new Map<string, ProblemSignal>();
	for (const s of before) byKey.set(signalKey(s), s);
	for (const s of now) {
		const prev = byKey.get(signalKey(s));
		byKey.set(signalKey(s), prev ? { ...s, startedAt: Math.min(prev.startedAt, s.startedAt), lastAt: Math.max(prev.lastAt, s.lastAt) } : s);
	}
	return [...byKey.values()].sort((a, b) => a.startedAt - b.startedAt || (signalKey(a) < signalKey(b) ? -1 : 1)).slice(0, PROBLEM_LIMITS.maxSignals);
}

export function planReconcile(open: StoredOpenProblem[], grouped: GroupedProblem[], now: number): ReconcilePlan {
	const taken = new Set<string>();
	const plan: ReconcilePlan = { create: [], update: [], close: [] };
	const keysOf = new Map(open.map((p) => [p.id, new Set(p.signals.map(signalKey))]));
	const oldestFirst = open.slice().sort((a, b) => a.startedAt - b.startedAt || (a.id < b.id ? -1 : 1));

	for (const g of grouped) {
		const keys = g.signals.map(signalKey);
		let best: StoredOpenProblem | null = null;
		let bestOverlap = 0;
		for (const p of oldestFirst) {
			if (taken.has(p.id)) continue;
			const mine = keysOf.get(p.id)!;
			const overlap = keys.filter((k) => mine.has(k)).length;
			if (overlap > bestOverlap) {
				best = p;
				bestOverlap = overlap;
			}
		}
		if (!best) best = oldestFirst.find((p) => !taken.has(p.id) && p.rootNode === g.root.node) ?? null;
		if (!best) {
			plan.create.push(g);
			continue;
		}
		taken.add(best.id);
		plan.update.push({ id: best.id, problem: g, signals: mergeSignals(best.signals, g.signals), startedAt: Math.min(best.startedAt, g.startedAt) });
	}
	for (const p of open) {
		if (!taken.has(p.id) && now - p.lastSignalAt >= PROBLEM_LIMITS.closeAfterMs) plan.close.push(p.id);
	}
	return plan;
}
