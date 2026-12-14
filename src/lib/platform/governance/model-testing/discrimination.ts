// SHIELD: model testing — the unfair discrimination test. Pure.
//
// From a file of decisions (one row per decision: a group, whether the
// outcome was favourable, optionally a model score) it computes, per group:
//
//   selection rate    favourable outcomes / decisions
//   adverse impact    the group's selection rate / the most favoured group's
//   ratio (AIR)       (the group with the highest rate); below 0.8 is flagged
//                     under the four-fifths rule of thumb
//   standardized      (group mean score − most favoured group's mean score) /
//   mean difference   the two groups' pooled standard deviation, when a score
//   (SMD)             column is given
//
// summariseDecisions runs where the file was opened (the browser) and keeps
// only per-group counts and score statistics; analyseGroups computes the
// measures from those aggregates alone, so the server recomputes them from
// what it is sent and stores no row of consumer data. The four-fifths rule is
// a screening heuristic, not a legal test: a flag is a prompt to look closer.

import type { CsvTable } from "./csv";

export const FOUR_FIFTHS = 0.8;
/** Groups with fewer decisions than this are marked as a small sample: their rates move a lot with one decision. */
export const SMALL_SAMPLE = 30;
/** Outcome values read as favourable when the person names none. */
export const DEFAULT_FAVOURABLE = ["1", "true", "yes", "y", "approved", "approve", "accepted", "accept", "favourable", "favorable", "paid", "pass"];

export type GroupAggregate = {
	group: string;
	/** Decisions in the group. */
	n: number;
	/** Favourable outcomes among them. */
	favourable: number;
	/** Decisions with a numeric score, and the scores' mean and sample standard deviation. */
	scored: number;
	meanScore: number | null;
	sdScore: number | null;
};

export type DiscriminationInput = {
	groupColumn: string;
	outcomeColumn: string;
	scoreColumn: string | null;
	favourableValues: string[];
	/** Rows read, and rows left out because the group or outcome was blank. */
	rows: number;
	skipped: number;
	groups: GroupAggregate[];
};

export type GroupResult = GroupAggregate & {
	rate: number;
	/** Null when no group had a favourable outcome. */
	air: number | null;
	flagged: boolean;
	smd: number | null;
	smallSample: boolean;
};

export type DiscriminationResult = {
	/** The most favoured group: the highest selection rate. */
	reference: string | null;
	threshold: number;
	groups: GroupResult[];
	/** Groups whose adverse impact ratio is below the threshold. */
	flagged: string[];
};

export type DiscriminationRecord = DiscriminationInput & { result: DiscriminationResult };

const round = (value: number, places = 4) => {
	const f = 10 ** places;
	return Math.round(value * f) / f;
};

const norm = (value: string) => value.trim().toLowerCase();

/**
 * Reads a decisions table into per-group aggregates. Rows with a blank group
 * or outcome are skipped and counted. Scores that are not numbers are left
 * out of the score statistics only.
 */
export function summariseDecisions(
	table: CsvTable,
	options: { groupColumn: string; outcomeColumn: string; scoreColumn?: string | null; favourableValues?: string[] }
): DiscriminationInput {
	const gi = table.headers.indexOf(options.groupColumn);
	const oi = table.headers.indexOf(options.outcomeColumn);
	const si = options.scoreColumn ? table.headers.indexOf(options.scoreColumn) : -1;
	const favourable = new Set((options.favourableValues?.length ? options.favourableValues : DEFAULT_FAVOURABLE).map(norm));
	// Welford's running mean and variance, per group.
	const acc = new Map<string, { n: number; fav: number; k: number; mean: number; m2: number }>();
	let skipped = 0;
	for (const row of table.rows) {
		const group = gi >= 0 ? (row[gi] ?? "").trim() : "";
		const outcome = oi >= 0 ? (row[oi] ?? "").trim() : "";
		if (!group || !outcome) {
			skipped += 1;
			continue;
		}
		const a = acc.get(group) ?? { n: 0, fav: 0, k: 0, mean: 0, m2: 0 };
		a.n += 1;
		if (favourable.has(norm(outcome))) a.fav += 1;
		if (si >= 0) {
			const raw = (row[si] ?? "").trim();
			const score = raw === "" ? NaN : Number(raw);
			if (Number.isFinite(score)) {
				a.k += 1;
				const delta = score - a.mean;
				a.mean += delta / a.k;
				a.m2 += delta * (score - a.mean);
			}
		}
		acc.set(group, a);
	}
	const groups: GroupAggregate[] = Array.from(acc.entries())
		.map(([group, a]) => ({
			group,
			n: a.n,
			favourable: a.fav,
			scored: a.k,
			meanScore: a.k ? round(a.mean, 6) : null,
			sdScore: a.k > 1 ? round(Math.sqrt(a.m2 / (a.k - 1)), 6) : null,
		}))
		.sort((x, y) => y.n - x.n || x.group.localeCompare(y.group));
	return {
		groupColumn: options.groupColumn,
		outcomeColumn: options.outcomeColumn,
		scoreColumn: si >= 0 ? options.scoreColumn ?? null : null,
		favourableValues: Array.from(favourable),
		rows: table.rows.length,
		skipped,
		groups,
	};
}

/** The standardized mean difference of a group's scores from the reference group's, or null when it cannot be computed. */
export function standardizedMeanDifference(group: GroupAggregate, reference: GroupAggregate): number | null {
	if (group.meanScore === null || reference.meanScore === null || group.sdScore === null || reference.sdScore === null) return null;
	if (group.scored < 2 || reference.scored < 2) return null;
	const pooledVariance = ((group.scored - 1) * group.sdScore ** 2 + (reference.scored - 1) * reference.sdScore ** 2) / (group.scored + reference.scored - 2);
	if (!(pooledVariance > 0)) return null;
	return round((group.meanScore - reference.meanScore) / Math.sqrt(pooledVariance));
}

/** Selection rates, adverse impact ratios against the most favoured group, the four-fifths flags and SMDs. */
export function analyseGroups(groups: GroupAggregate[], threshold = FOUR_FIFTHS): DiscriminationResult {
	const usable = groups.filter((g) => g.n > 0);
	const rated = usable.map((g) => ({ g, rate: g.favourable / g.n }));
	// The most favoured group: highest rate; on a tie the larger group, then by name, so the choice is stable.
	const best = [...rated].sort((a, b) => b.rate - a.rate || b.g.n - a.g.n || a.g.group.localeCompare(b.g.group))[0];
	const top = best?.rate ?? 0;
	const results: GroupResult[] = rated.map(({ g, rate }) => {
		const air = top > 0 ? round(rate / top) : null;
		return {
			...g,
			rate: round(rate),
			air,
			flagged: air !== null && air < threshold,
			smd: best.g !== g ? standardizedMeanDifference(g, best.g) : g.meanScore !== null ? 0 : null,
			smallSample: g.n < SMALL_SAMPLE,
		};
	});
	return {
		reference: best && top > 0 ? best.g.group : null,
		threshold,
		groups: results,
		flagged: results.filter((r) => r.flagged).map((r) => r.group),
	};
}

/** The record a validation keeps: the aggregates as sent, and the measures computed from them. */
export function discriminationRecord(input: DiscriminationInput): DiscriminationRecord {
	return { ...input, result: analyseGroups(input.groups) };
}
