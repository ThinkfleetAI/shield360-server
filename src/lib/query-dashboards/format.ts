import type { PanelOptions, Reducer, ThresholdColor, Unit, ValueMapping } from "@/lib/query-dashboards/definition";
import type { PanelData, ResultValue } from "@/lib/query-dashboards/loading";

// SHIELD: query dashboards — turning an engine answer into what a panel
// shows: named series, one number per series, and values in the panel's unit.
// Pure.

export type NamedSeries = { key: string; name: string; labels: Record<string, string>; values: (number | null)[] };

export const numberOf = (v: ResultValue): number | null => (v === null ? null : typeof v === "number" ? v : v === "NaN" ? NaN : v === "+Inf" ? Infinity : -Infinity);

/** A series' name: the legend with {{label}} filled in, else its labels, else the query's name. */
export function seriesName(resultName: string, labels: Record<string, string>, legend: string): string {
	if (legend.trim()) return legend.replace(/\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g, (_, key: string) => labels[key] ?? "");
	const parts = Object.entries(labels)
		.filter(([k]) => k !== "__name__")
		.map(([k, v]) => `${k}="${v}"`);
	return parts.length ? `{${parts.join(", ")}}` : resultName;
}

/** Every returned series, named by the panel's legend. */
export function seriesOf(data: PanelData, legend: string): NamedSeries[] {
	return data.results.flatMap((r) =>
		r.series.map((s, i) => ({ key: `${r.name}:${i}`, name: seriesName(r.name, s.labels, legend), labels: s.labels, values: s.values.map(numberOf) }))
	);
}

/** One number for a series. Values that are missing or not finite are left out. */
export function reduceValues(values: readonly (number | null)[], reducer: Reducer): number | null {
	const xs = values.filter((v): v is number => v !== null && Number.isFinite(v));
	if (!xs.length) return null;
	switch (reducer) {
		case "last":
			return xs[xs.length - 1];
		case "sum":
			return xs.reduce((a, b) => a + b, 0);
		case "min":
			return Math.min(...xs);
		case "max":
			return Math.max(...xs);
		case "avg":
			return xs.reduce((a, b) => a + b, 0) / xs.length;
		default:
			return null;
	}
}

const SIZES = ["B", "KB", "MB", "GB", "TB", "PB"];

function fixed(v: number, decimals: number | null): string {
	const abs = Math.abs(v);
	if (decimals !== null) return v.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
	if (abs !== 0 && (abs < 0.001 || abs >= 1e12)) return v.toExponential(2);
	if (abs >= 1e6) return `${(v / 1e6).toLocaleString("en-US", { maximumFractionDigits: 2 })}M`;
	if (abs >= 1e4) return `${(v / 1e3).toLocaleString("en-US", { maximumFractionDigits: 1 })}K`;
	return v.toLocaleString("en-US", { maximumFractionDigits: abs < 1 ? 3 : 2 });
}

/** A value in the panel's unit, e.g. 1.2 s, 450 ms, 3.4 MB, $12.30, 2.5 req/s. */
export function formatValue(v: number | null, unit: Unit, decimals: number | null = null): string {
	if (v === null) return "—";
	if (Number.isNaN(v)) return "NaN";
	if (!Number.isFinite(v)) return v > 0 ? "∞" : "-∞";
	switch (unit) {
		case "percent":
			return `${fixed(v, decimals ?? (Math.abs(v) < 10 ? 2 : 1))}%`;
		case "seconds":
			if (Math.abs(v) < 1 && v !== 0) return `${fixed(v * 1000, decimals ?? 0)} ms`;
			return `${fixed(v, decimals ?? 2)} s`;
		case "milliseconds":
			if (Math.abs(v) >= 1000) return `${fixed(v / 1000, decimals ?? 2)} s`;
			return `${fixed(v, decimals ?? 0)} ms`;
		case "bytes": {
			let i = 0;
			let n = Math.abs(v);
			while (n >= 1024 && i < SIZES.length - 1) {
				n /= 1024;
				i++;
			}
			return `${v < 0 ? "-" : ""}${fixed(n, decimals ?? (i ? 1 : 0))} ${SIZES[i]}`;
		}
		case "usd":
			return `${v < 0 ? "-" : ""}$${Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: decimals ?? 2, maximumFractionDigits: decimals ?? 2 })}`;
		case "reqps":
			return `${fixed(v, decimals)}/s`;
		// SHIELD: more panel types — span durations are nanoseconds; counts are whole numbers.
		case "nanoseconds":
			if (Math.abs(v) >= 1e9) return `${fixed(v / 1e9, decimals ?? 2)} s`;
			if (Math.abs(v) >= 1e6) return `${fixed(v / 1e6, decimals ?? 1)} ms`;
			if (Math.abs(v) >= 1e3) return `${fixed(v / 1e3, decimals ?? 0)} µs`;
			return `${fixed(v, decimals ?? 0)} ns`;
		case "count":
			return fixed(v, decimals ?? (Number.isInteger(v) ? 0 : 1));
		default:
			return fixed(v, decimals);
	}
}

/** The color of the highest threshold a value reaches, or null. */
export function thresholdColor(v: number | null, thresholds: PanelOptions["thresholds"]): ThresholdColor | null {
	if (v === null || !Number.isFinite(v)) return null;
	let color: ThresholdColor | null = null;
	for (const t of thresholds) if (v >= t.value) color = t.color;
	return color;
}

/** For the heatmap: series ordered by their `le` bound when they have one (histogram buckets), else by name. */
export function heatmapRows(series: readonly NamedSeries[]): NamedSeries[] {
	const bound = (s: NamedSeries) => {
		const le = s.labels.le;
		if (le === undefined) return NaN;
		return le === "+Inf" ? Infinity : Number(le);
	};
	return [...series].sort((a, b) => {
		const x = bound(a);
		const y = bound(b);
		if (!Number.isNaN(x) && !Number.isNaN(y)) return y - x;
		return a.name.localeCompare(b.name);
	});
}

// ── SHIELD: more panel types ───────────────────────────────────────────────

/** The mapping a value falls under (the first that matches), or null. */
export function mapValue(v: number | null, mappings: readonly ValueMapping[]): ValueMapping | null {
	if (v === null || !Number.isFinite(v)) return null;
	for (const mp of mappings) {
		if (mp.type === "value" && mp.value === v) return mp;
		if (mp.type === "range" && (mp.from === null || v >= mp.from) && (mp.to === null || v <= mp.to)) return mp;
	}
	return null;
}

/** A value as a panel shows it: a mapping's words, else the value in its unit; with its color (mapping first, then thresholds). */
export function displayValue(v: number | null, options: Pick<PanelOptions, "unit" | "decimals" | "thresholds" | "mappings">): { text: string; color: ThresholdColor | null } {
	const mapped = mapValue(v, options.mappings);
	return { text: mapped ? mapped.text : formatValue(v, options.unit, options.decimals), color: mapped?.color ?? thresholdColor(v, options.thresholds) };
}

export type Ranked = { key: string; name: string; value: number; index: number };

/** Series reduced to one number each, largest first, at most `limit`. */
export function rankSeries(series: readonly NamedSeries[], reducer: Reducer, limit: number): Ranked[] {
	return series
		.map((s, index) => ({ key: s.key, name: s.name, value: reduceValues(s.values, reducer), index }))
		.filter((r): r is Ranked => r.value !== null)
		.sort((a, b) => b.value - a.value)
		.slice(0, Math.max(1, limit));
}

export type HistogramBin = { label: string; from: number; to: number; count: number };

/**
 * A histogram. Series that are Prometheus buckets (an `le` label) are drawn as
 * their buckets: each series reduced, then cumulative counts turned into
 * per-bucket counts. Otherwise every point of every series is counted into
 * `buckets` equal-width bins between the smallest and largest value.
 */
export function histogramBins(series: readonly NamedSeries[], buckets: number, reducer: Reducer = "last"): HistogramBin[] {
	const withLe = series.filter((s) => s.labels.le !== undefined);
	if (withLe.length && withLe.length === series.length) {
		const bounds = new Map<number, number>();
		for (const s of withLe) {
			const le = s.labels.le === "+Inf" ? Infinity : Number(s.labels.le);
			if (Number.isNaN(le)) continue;
			bounds.set(le, (bounds.get(le) || 0) + (reduceValues(s.values, reducer) ?? 0));
		}
		const sorted = Array.from(bounds.entries()).sort((a, b) => a[0] - b[0]);
		let prevBound = 0;
		let prevCount = 0;
		return sorted.map(([le, cumulative]) => {
			const bin = { label: Number.isFinite(le) ? `≤ ${le}` : `> ${prevBound}`, from: prevBound, to: le, count: Math.max(0, cumulative - prevCount) };
			prevBound = le;
			prevCount = cumulative;
			return bin;
		});
	}
	const values = series.flatMap((s) => s.values).filter((v): v is number => v !== null && Number.isFinite(v));
	if (!values.length) return [];
	const lo = Math.min(...values);
	const hi = Math.max(...values);
	const n = Math.max(1, Math.min(buckets, 100));
	if (lo === hi) return [{ label: String(lo), from: lo, to: hi, count: values.length }];
	const width = (hi - lo) / n;
	const bins: HistogramBin[] = Array.from({ length: n }, (_, i) => ({ label: "", from: lo + i * width, to: i === n - 1 ? hi : lo + (i + 1) * width, count: 0 }));
	for (const v of values) bins[Math.min(n - 1, Math.floor((v - lo) / width))].count += 1;
	return bins;
}

export type StateSegment = { start: number; end: number; text: string; color: ThresholdColor | null; value: number | null };

/** A series as runs of the same displayed state (mapping or threshold), for the state timeline. */
export function stateSegments(times: readonly number[], values: readonly (number | null)[], options: Pick<PanelOptions, "unit" | "decimals" | "thresholds" | "mappings">): StateSegment[] {
	const out: StateSegment[] = [];
	for (let i = 0; i < times.length; i++) {
		const v = values[i] ?? null;
		const shown = v === null || !Number.isFinite(v) ? { text: "—", color: null } : displayValue(v, options);
		const end = i + 1 < times.length ? times[i + 1] : times[i] + (times.length > 1 ? times[1] - times[0] : 1);
		const last = out[out.length - 1];
		if (last && last.text === shown.text && last.color === shown.color) last.end = end;
		else out.push({ start: times[i], end, text: shown.text, color: shown.color, value: v });
	}
	return out;
}

/** Pairs of the first two series' points at the same times, for the scatter plot. */
export function scatterPoints(series: readonly NamedSeries[], times: readonly number[]): { x: number; y: number; t: number }[] {
	if (series.length < 2) return [];
	const [xs, ys] = series;
	const out: { x: number; y: number; t: number }[] = [];
	for (let i = 0; i < times.length; i++) {
		const x = xs.values[i];
		const y = ys.values[i];
		if (x !== null && y !== null && Number.isFinite(x) && Number.isFinite(y)) out.push({ x, y, t: times[i] });
	}
	return out;
}
