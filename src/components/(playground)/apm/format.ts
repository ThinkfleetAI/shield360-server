// SHIELD: APM — number formats shared by the Services views.

export const fmtMs = (v: number | null | undefined): string => {
	if (v == null || !Number.isFinite(v)) return "—";
	if (v >= 1000) return `${(v / 1000).toFixed(v >= 10_000 ? 0 : 2)} s`;
	return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ms`;
};

export const fmtRate = (v: number): string => (v >= 100 ? Math.round(v).toLocaleString() : v >= 1 ? v.toFixed(1) : v.toFixed(3));

export const fmtPct = (v: number | null | undefined, digits = 1): string => (v == null || !Number.isFinite(v) ? "—" : `${(v * 100).toFixed(digits)}%`);

export const fmtCount = (v: number): string => new Intl.NumberFormat(undefined, { notation: v >= 100_000 ? "compact" : "standard", maximumFractionDigits: 1 }).format(v);

/** Tailwind text color for an error rate: red above 5%, amber above 1%. */
export const errorTone = (rate: number): string =>
	rate > 0.05 ? "text-rose-600 dark:text-rose-400" : rate > 0.01 ? "text-amber-600 dark:text-amber-400" : "text-stone-700 dark:text-stone-300";

/** Badge classes for an Apdex score: good from 0.94, fair from 0.85, else poor. */
export const apdexTone = (v: number | null): string =>
	v == null
		? "bg-stone-100 text-stone-500 dark:bg-stone-800 dark:text-stone-400"
		: v >= 0.94
			? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300"
			: v >= 0.85
				? "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300"
				: "bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300";

export const fmtAgo = (ms: number | null, now = Date.now()): string => {
	if (ms == null) return "—";
	const s = Math.max(0, Math.round((now - ms) / 1000));
	if (s < 60) return `${s}s ago`;
	if (s < 3600) return `${Math.round(s / 60)}m ago`;
	if (s < 86_400) return `${Math.round(s / 3600)}h ago`;
	return `${Math.round(s / 86_400)}d ago`;
};
