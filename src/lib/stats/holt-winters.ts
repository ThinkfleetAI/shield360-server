// SHIELD: seasonal forecasting — additive Holt-Winters (triple exponential
// smoothing), in plain TypeScript with no dependencies.
//
//   level_t  = α (y_t − s_{t−m}) + (1 − α)(level_{t−1} + φ·trend_{t−1})
//   trend_t  = β (level_t − level_{t−1}) + (1 − β) φ·trend_{t−1}
//   season_t = γ (y_t − level_t) + (1 − γ) s_{t−m}
//   ŷ_{t+h}  = level_t + (φ + … + φ^h)·trend_t + s_{t+h−m(⌊(h−1)/m⌋+1)}
//
// The trend is damped (φ = 0.98 by default) so a short climb is not
// projected forever. α, β and γ are picked from a small grid by the
// one-step-ahead squared error over the history; the band is an approximate
// 80% interval from the residuals' spread, widened with the square root of
// the steps ahead. With fewer than two full seasons it falls back to Holt's
// linear method (no season), and with fewer than four points to the mean.
// Cheap: a 336-point history (two weeks hourly) fits in well under a
// millisecond per grid point.

export type HoltWintersFit = {
	method: "holt_winters" | "holt" | "mean";
	alpha: number;
	beta: number;
	gamma: number;
	phi: number;
	period: number;
	level: number;
	trend: number;
	/** The last `period` seasonal terms, oldest first. */
	season: number[];
	/** Root mean squared one-step error over the history. */
	rmse: number;
	points: number;
};

export type ForecastPoint = { step: number; value: number; low: number; high: number };

const GRID = [0.05, 0.1, 0.2, 0.3, 0.5, 0.7];
const TREND_GRID = [0.01, 0.05, 0.1, 0.2];
export const DEFAULT_PHI = 0.98;
const Z_80 = 1.28;

const finite = (values: number[]) => values.map((v) => (Number.isFinite(v) ? v : 0));
const average = (values: number[]) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0);

type State = { level: number; trend: number; season: number[]; sse: number; n: number };

function run(y: number[], period: number, alpha: number, beta: number, gamma: number, phi: number, seasonal: boolean): State {
	// Start: level is the first season's mean, trend the mean change between the first two seasons, season the first season's deviations.
	const m = seasonal ? period : 1;
	let level: number;
	let trend: number;
	let season: number[];
	let start: number;
	if (seasonal) {
		const first = y.slice(0, m);
		const second = y.slice(m, 2 * m);
		level = average(first);
		trend = (average(second) - level) / m;
		season = first.map((v) => v - level);
		start = m;
	} else {
		level = y[0];
		trend = y.length > 1 ? y[1] - y[0] : 0;
		season = [0];
		start = 1;
	}
	let sse = 0;
	let n = 0;
	for (let t = start; t < y.length; t++) {
		const s = seasonal ? season[t % m] : 0;
		const predicted = level + phi * trend + s;
		const err = y[t] - predicted;
		sse += err * err;
		n += 1;
		const prevLevel = level;
		level = alpha * (y[t] - s) + (1 - alpha) * (prevLevel + phi * trend);
		trend = beta * (level - prevLevel) + (1 - beta) * phi * trend;
		if (seasonal) season[t % m] = gamma * (y[t] - level) + (1 - gamma) * s;
	}
	// Rotate so the season is in time order ending at the last point.
	const ordered = seasonal ? Array.from({ length: m }, (_, i) => season[(y.length + i) % m]) : [0];
	return { level, trend, season: ordered, sse, n };
}

/** Fits the series. `period` is the season length in points (24 for hourly points with a daily cycle). */
export function fitHoltWinters(series: number[], period: number, { phi = DEFAULT_PHI }: { phi?: number } = {}): HoltWintersFit {
	const y = finite(series);
	if (y.length < 4) {
		const mean = average(y);
		const rmse = Math.sqrt(average(y.map((v) => (v - mean) ** 2)));
		return { method: "mean", alpha: 0, beta: 0, gamma: 0, phi: 1, period: 1, level: mean, trend: 0, season: [0], rmse, points: y.length };
	}
	const seasonal = period >= 2 && y.length >= 2 * period + 2;
	let best: { state: State; alpha: number; beta: number; gamma: number } | null = null;
	for (const alpha of GRID) {
		for (const beta of TREND_GRID) {
			for (const gamma of seasonal ? GRID : [0]) {
				const state = run(y, period, alpha, beta, gamma, phi, seasonal);
				if (!best || state.sse < best.state.sse) best = { state, alpha, beta, gamma };
			}
		}
	}
	const { state, alpha, beta, gamma } = best!;
	return {
		method: seasonal ? "holt_winters" : "holt",
		alpha,
		beta,
		gamma,
		phi,
		period: seasonal ? period : 1,
		level: state.level,
		trend: state.trend,
		season: state.season,
		rmse: state.n ? Math.sqrt(state.sse / state.n) : 0,
		points: y.length,
	};
}

/** The next `steps` points, with an approximate 80% band. `floor` clamps values that cannot go below it (counts: 0). */
export function forecastHoltWinters(fit: HoltWintersFit, steps: number, { floor }: { floor?: number } = {}): ForecastPoint[] {
	const out: ForecastPoint[] = [];
	let damp = 0;
	for (let h = 1; h <= steps; h++) {
		damp += fit.phi ** h;
		const s = fit.method === "holt_winters" ? fit.season[(h - 1) % fit.period] : 0;
		const value = fit.level + (fit.method === "mean" ? 0 : damp * fit.trend) + s;
		const spread = Z_80 * fit.rmse * Math.sqrt(h);
		const clamp = (v: number) => (floor === undefined ? v : Math.max(floor, v));
		out.push({ step: h, value: clamp(value), low: clamp(value - spread), high: clamp(value + spread) });
	}
	return out;
}

/** The first step at which the forecast (its point, or its high edge with `edge: "high"`) is above `threshold`, or null within the steps. */
export function firstCrossing(points: ForecastPoint[], threshold: number, edge: "value" | "high" = "value"): number | null {
	for (const p of points) if (p[edge] > threshold) return p.step;
	return null;
}
