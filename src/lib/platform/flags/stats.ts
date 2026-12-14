// SHIELD: feature flags — the statistics behind experiment results. Pure and
// dependency-free; the inputs are ClickHouse aggregates (counts, sums, means,
// sample variances), never raw rows.
//
// Rates (conversion, error rate) are compared with the two-proportion z-test
// (pooled standard error for the test, unpooled for the interval of the
// difference) and each arm's rate has a Wilson score interval. Means (cost
// per call, latency, a numeric attribute) are compared with Welch's t-test
// (unequal variances, Welch–Satterthwaite degrees of freedom) and each arm's
// mean has a Student-t interval.
//
// Assumptions, stated on the screen and in the docs: observations (spans)
// are independent; the sample is large enough for the normal approximation
// (at least the minimum sample per arm, and for rates at least 5 successes
// and 5 failures); the test is two-sided at a fixed horizon. Looking at the
// result again and again and stopping when it first looks significant
// inflates false positives: no result is shown below the minimum sample, and
// the significance level is divided by the number of comparisons with the
// control (Bonferroni) when there are more than two variations.

/** erfc(x), Numerical Recipes' Chebyshev fit: relative error below 1.2e-7 everywhere. */
function erfc(x: number): number {
	const z = Math.abs(x);
	const t = 1 / (1 + 0.5 * z);
	const r =
		t *
		Math.exp(
			-z * z -
				1.26551223 +
				t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277))))))))
		);
	return x >= 0 ? r : 2 - r;
}

/** The standard normal CDF. */
export function normalCdf(z: number): number {
	return 0.5 * erfc(-z / Math.SQRT2);
}

/** The standard normal quantile (Acklam's rational approximation, refined by one Newton step). */
export function normalQuantile(p: number): number {
	if (!(p > 0 && p < 1)) return p <= 0 ? -Infinity : Infinity;
	const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239];
	const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
	const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
	const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
	const lo = 0.02425;
	let x: number;
	if (p < lo) {
		const q = Math.sqrt(-2 * Math.log(p));
		x = (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
	} else if (p <= 1 - lo) {
		const q = p - 0.5;
		const r = q * q;
		x = ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
	} else {
		const q = Math.sqrt(-2 * Math.log(1 - p));
		x = -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
	}
	const e = normalCdf(x) - p;
	const u = e * Math.sqrt(2 * Math.PI) * Math.exp((x * x) / 2);
	return x - u / (1 + (x * u) / 2);
}

function logGamma(x: number): number {
	const g = [76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5];
	let y = x;
	const tmp = x + 5.5 - (x + 0.5) * Math.log(x + 5.5);
	let ser = 1.000000000190015;
	for (const c of g) ser += c / ++y;
	return -tmp + Math.log((2.5066282746310005 * ser) / x);
}

/** The continued fraction of the regularised incomplete beta function (modified Lentz). */
function betaFraction(a: number, b: number, x: number): number {
	const tiny = 1e-300;
	let c = 1;
	let d = 1 - ((a + b) * x) / (a + 1);
	if (Math.abs(d) < tiny) d = tiny;
	d = 1 / d;
	let h = d;
	for (let m = 1; m <= 300; m++) {
		const m2 = 2 * m;
		let aa = (m * (b - m) * x) / ((a + m2 - 1) * (a + m2));
		d = 1 + aa * d;
		if (Math.abs(d) < tiny) d = tiny;
		c = 1 + aa / c;
		if (Math.abs(c) < tiny) c = tiny;
		d = 1 / d;
		h *= d * c;
		aa = (-(a + m) * (a + b + m) * x) / ((a + m2) * (a + m2 + 1));
		d = 1 + aa * d;
		if (Math.abs(d) < tiny) d = tiny;
		c = 1 + aa / c;
		if (Math.abs(c) < tiny) c = tiny;
		d = 1 / d;
		const delta = d * c;
		h *= delta;
		if (Math.abs(delta - 1) < 1e-12) break;
	}
	return h;
}

/** I_x(a, b), the regularised incomplete beta function. */
export function incompleteBeta(x: number, a: number, b: number): number {
	if (x <= 0) return 0;
	if (x >= 1) return 1;
	const front = Math.exp(logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x));
	if (x < (a + 1) / (a + b + 2)) return (front * betaFraction(a, b, x)) / a;
	return 1 - (front * betaFraction(b, a, 1 - x)) / b;
}

/** Student's t CDF with `df` degrees of freedom (df may be fractional, as Welch's is). */
export function studentTCdf(t: number, df: number): number {
	if (!Number.isFinite(t)) return t > 0 ? 1 : 0;
	if (df > 1e7) return normalCdf(t);
	const x = df / (df + t * t);
	const tail = 0.5 * incompleteBeta(x, df / 2, 0.5);
	return t >= 0 ? 1 - tail : tail;
}

/** The t value below which `p` of the distribution lies (bisection on the CDF). */
export function studentTQuantile(p: number, df: number): number {
	if (df > 1e7) return normalQuantile(p);
	let lo = -1e3;
	let hi = 1e3;
	for (let i = 0; i < 200; i++) {
		const mid = (lo + hi) / 2;
		if (studentTCdf(mid, df) < p) lo = mid;
		else hi = mid;
		if (hi - lo < 1e-10) break;
	}
	return (lo + hi) / 2;
}

/** Wilson score interval for a rate of `successes` in `n`. */
export function wilsonInterval(successes: number, n: number, alpha = 0.05): [number, number] | null {
	if (!(n > 0)) return null;
	const z = normalQuantile(1 - alpha / 2);
	const p = successes / n;
	const denom = 1 + (z * z) / n;
	const centre = (p + (z * z) / (2 * n)) / denom;
	const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denom;
	return [Math.max(0, centre - half), Math.min(1, centre + half)];
}

export type ProportionTest = { difference: number; ci: [number, number]; z: number; pValue: number };

/** Two-proportion z-test of B against A (two-sided), and the interval of pB − pA. */
export function twoProportionTest(a: { n: number; successes: number }, b: { n: number; successes: number }, alpha = 0.05): ProportionTest | null {
	if (!(a.n > 0 && b.n > 0)) return null;
	const pa = a.successes / a.n;
	const pb = b.successes / b.n;
	const pooled = (a.successes + b.successes) / (a.n + b.n);
	const sePooled = Math.sqrt(pooled * (1 - pooled) * (1 / a.n + 1 / b.n));
	const difference = pb - pa;
	const z = sePooled > 0 ? difference / sePooled : 0;
	const pValue = sePooled > 0 ? 2 * (1 - normalCdf(Math.abs(z))) : 1;
	const se = Math.sqrt((pa * (1 - pa)) / a.n + (pb * (1 - pb)) / b.n);
	const q = normalQuantile(1 - alpha / 2);
	return { difference, ci: [difference - q * se, difference + q * se], z, pValue: Math.min(1, Math.max(0, pValue)) };
}

export type MeanSample = { n: number; mean: number; variance: number };
export type WelchTest = { difference: number; ci: [number, number]; t: number; df: number; pValue: number };

/** Welch's t-test of B's mean against A's (two-sided), and the interval of meanB − meanA. */
export function welchTest(a: MeanSample, b: MeanSample, alpha = 0.05): WelchTest | null {
	if (!(a.n > 1 && b.n > 1)) return null;
	const va = Math.max(0, a.variance) / a.n;
	const vb = Math.max(0, b.variance) / b.n;
	const se = Math.sqrt(va + vb);
	const difference = b.mean - a.mean;
	if (!(se > 0)) return { difference, ci: [difference, difference], t: 0, df: a.n + b.n - 2, pValue: difference === 0 ? 1 : 0 };
	const df = (va + vb) ** 2 / ((va * va) / (a.n - 1) + (vb * vb) / (b.n - 1));
	const t = difference / se;
	const pValue = 2 * (1 - studentTCdf(Math.abs(t), df));
	const q = studentTQuantile(1 - alpha / 2, df);
	return { difference, ci: [difference - q * se, difference + q * se], t, df, pValue: Math.min(1, Math.max(0, pValue)) };
}

/** A Student-t interval for one mean. */
export function meanInterval(s: MeanSample, alpha = 0.05): [number, number] | null {
	if (!(s.n > 1)) return null;
	const half = studentTQuantile(1 - alpha / 2, s.n - 1) * Math.sqrt(Math.max(0, s.variance) / s.n);
	return [s.mean - half, s.mean + half];
}

/** The per-comparison level for `comparisons` tests against the control (Bonferroni). */
export const bonferroni = (alpha: number, comparisons: number) => alpha / Math.max(1, comparisons);
