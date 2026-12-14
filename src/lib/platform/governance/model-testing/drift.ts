// SHIELD: model testing — drift, as the population stability index. Pure.
//
//   PSI = Σ (actual_i − expected_i) × ln(actual_i / expected_i)
//
// over bins, where expected is the baseline distribution (the data the model
// was built or last validated on) and actual the current one, each as
// proportions. A bin empty on either side is given a small floor so the
// logarithm stays finite. The usual reading, and the default thresholds:
// below 0.1 stable, 0.1 to 0.25 worth watching, 0.25 or more a shift to act
// on. Thresholds are the organisation's to set.
//
// psiFromSamples bins two columns of numbers (in the browser, where the file
// was opened) on the baseline's deciles, so only bin proportions are kept.

export const DRIFT_LEVELS = ["stable", "watch", "act"] as const;
export type DriftLevel = (typeof DRIFT_LEVELS)[number];

export const DEFAULT_WARN = 0.1;
export const DEFAULT_ACT = 0.25;
/** The floor an empty bin's proportion is raised to. */
export const EMPTY_BIN = 0.0001;

const round = (value: number, places = 6) => {
	const f = 10 ** places;
	return Math.round(value * f) / f;
};

export type PsiBin = { label: string; expected: number; actual: number; contribution: number };
export type PsiResult = { value: number; bins: PsiBin[] };

/** Counts or proportions to proportions summing to 1; null when the total is not positive or a value is negative. */
export function toProportions(values: number[]): number[] | null {
	if (!values.length || values.some((v) => !Number.isFinite(v) || v < 0)) return null;
	const total = values.reduce((s, v) => s + v, 0);
	if (!(total > 0)) return null;
	return values.map((v) => v / total);
}

/**
 * The population stability index of two binned distributions, given as counts
 * or proportions over the same bins. Null when they differ in length, have
 * fewer than two bins, or either is empty.
 */
export function psi(expected: number[], actual: number[], labels: string[] = []): PsiResult | null {
	if (expected.length !== actual.length || expected.length < 2) return null;
	const e = toProportions(expected);
	const a = toProportions(actual);
	if (!e || !a) return null;
	let value = 0;
	const bins: PsiBin[] = e.map((ei, i) => {
		const pe = Math.max(ei, EMPTY_BIN);
		const pa = Math.max(a[i], EMPTY_BIN);
		const contribution = (pa - pe) * Math.log(pa / pe);
		value += contribution;
		return { label: labels[i] || String(i + 1), expected: round(ei), actual: round(a[i]), contribution: round(contribution) };
	});
	return { value: round(value, 4), bins };
}

/** stable below warn, watch from warn, act from act. */
export function driftLevel(value: number, warnAt = DEFAULT_WARN, actAt = DEFAULT_ACT): DriftLevel {
	if (value >= actAt) return "act";
	if (value >= warnAt) return "watch";
	return "stable";
}

/** Bin edges at the baseline's quantiles, without repeats (a column with few distinct values gets fewer bins). */
export function quantileEdges(baseline: number[], bins = 10): number[] {
	const sorted = baseline.filter(Number.isFinite).sort((x, y) => x - y);
	if (!sorted.length) return [];
	const edges: number[] = [];
	for (let i = 1; i < bins; i += 1) {
		const edge = sorted[Math.min(sorted.length - 1, Math.floor((i * sorted.length) / bins))];
		if (!edges.length || edge > edges[edges.length - 1]) edges.push(edge);
	}
	// An edge equal to the smallest value would leave the first bin empty by construction.
	return edges.filter((edge) => edge > sorted[0]);
}

/** Counts of values per bin: bin i holds values below edges[i] and at or above edges[i − 1]. */
export function binCounts(values: number[], edges: number[]): number[] {
	const counts = new Array(edges.length + 1).fill(0);
	for (const v of values) {
		if (!Number.isFinite(v)) continue;
		let i = 0;
		while (i < edges.length && v >= edges[i]) i += 1;
		counts[i] += 1;
	}
	return counts;
}

const fmt = (v: number) => (Math.abs(v) >= 1000 || Number.isInteger(v) ? String(v) : String(round(v, 4)));

/** Labels for the bins edges make: "< 3", "3 – 7", "≥ 7". */
export function binLabels(edges: number[]): string[] {
	if (!edges.length) return ["all"];
	return [`< ${fmt(edges[0])}`, ...edges.slice(1).map((edge, i) => `${fmt(edges[i])} – ${fmt(edge)}`), `≥ ${fmt(edges[edges.length - 1])}`];
}

/** Bins a baseline and a current column of numbers on the baseline's quantiles: counts per bin and their labels. */
export function binSamples(baseline: number[], current: number[], bins = 10): { labels: string[]; expected: number[]; actual: number[] } {
	const edges = quantileEdges(baseline, bins);
	return { labels: binLabels(edges), expected: binCounts(baseline, edges), actual: binCounts(current, edges) };
}

/** PSI straight from two columns of numbers. Null when either has no numbers or the baseline has a single value. */
export function psiFromSamples(baseline: number[], current: number[], bins = 10): PsiResult | null {
	const { labels, expected, actual } = binSamples(baseline, current, bins);
	return psi(expected, actual, labels);
}

/** Text cells to numbers, leaving out what is not one. */
export const numbers = (cells: string[]) => cells.map((c) => (c.trim() === "" ? NaN : Number(c))).filter(Number.isFinite);
