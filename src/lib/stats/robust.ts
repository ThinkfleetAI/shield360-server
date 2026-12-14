// SHIELD: small, dependency-free statistics shared by the budget forecast
// (lib/budgets/forecast.ts) and the behavior engine (lib/behavior). Pure and
// client-safe. Every function ignores values that are not finite numbers, so
// a NaN from a bad row never poisons a baseline.

/** The constant that makes the MAD a consistent estimate of a normal standard deviation. */
export const MAD_TO_SIGMA = 1.4826;

const finiteOnly = (values: readonly number[]) => values.filter((v) => typeof v === "number" && Number.isFinite(v));

export const sum = (values: readonly number[]) => finiteOnly(values).reduce((a, b) => a + b, 0);

export function mean(values: readonly number[]): number {
	const clean = finiteOnly(values);
	return clean.length ? sum(clean) / clean.length : 0;
}

export function median(values: readonly number[]): number {
	const sorted = finiteOnly(values).sort((a, b) => a - b);
	if (!sorted.length) return 0;
	const mid = Math.floor(sorted.length / 2);
	return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Median absolute deviation from the median (unscaled). 0 for fewer than two values. */
export function mad(values: readonly number[], center = median(values)): number {
	const clean = finiteOnly(values);
	if (clean.length < 2) return 0;
	return median(clean.map((v) => Math.abs(v - center)));
}

/** Least-squares line through points, with R². Null when x does not vary or fewer than two points. */
export function fitLine(points: readonly { x: number; y: number }[]): { intercept: number; slope: number; r2: number } | null {
	const clean = points.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
	if (clean.length < 2) return null;
	const mx = mean(clean.map((p) => p.x));
	const my = mean(clean.map((p) => p.y));
	let sxx = 0;
	let sxy = 0;
	let syy = 0;
	for (const { x, y } of clean) {
		sxx += (x - mx) ** 2;
		sxy += (x - mx) * (y - my);
		syy += (y - my) ** 2;
	}
	if (sxx === 0) return null;
	const slope = sxy / sxx;
	const r2 = syy === 0 ? 0 : (sxy * sxy) / (sxx * syy);
	return { intercept: my - slope * mx, slope, r2 };
}
