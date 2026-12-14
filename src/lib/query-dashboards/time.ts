// SHIELD: query dashboards — the time ranges a dashboard (and the Query page)
// offers, and the step each reads at.
//
// Steps divide the common windows (1m, 5m, 1h) so the engine's bucket grid
// stays coarse (lib/query/plan.ts: g = gcd(step, range)). Pure.

export const RANGES = [
	{ id: "15m", ms: 15 * 60_000 },
	{ id: "1h", ms: 3_600_000 },
	{ id: "6h", ms: 6 * 3_600_000 },
	{ id: "24h", ms: 24 * 3_600_000 },
	{ id: "7d", ms: 7 * 86_400_000 },
] as const;

export type RangeId = (typeof RANGES)[number]["id"];

export const RANGE_IDS: readonly RangeId[] = RANGES.map((r) => r.id);

export const isRangeId = (value: unknown): value is RangeId => typeof value === "string" && (RANGE_IDS as readonly string[]).includes(value);

/** Seconds between points for each range. */
export const STEP_FOR: Readonly<Record<RangeId, number>> = Object.freeze({ "15m": 15, "1h": 60, "6h": 120, "24h": 300, "7d": 3600 });

/** The builder's default window for each range. */
export const WINDOW_FOR: Readonly<Record<RangeId, string>> = Object.freeze({ "15m": "1m", "1h": "5m", "6h": "10m", "24h": "1h", "7d": "1h" });

export const rangeMs = (id: RangeId) => RANGES.find((r) => r.id === id)?.ms ?? 3_600_000;

/**
 * The window a panel reads: it ends on a whole step, so panels loaded within
 * the same step send the same request and share the engine's 15 s answer cache.
 */
export function windowOf(range: RangeId, nowMs: number, stepSeconds = STEP_FOR[range]): { start: number; end: number; step: number } {
	const stepMs = stepSeconds * 1000;
	const end = Math.floor(nowMs / stepMs) * stepMs;
	return { start: (end - rangeMs(range)) / 1000, end: end / 1000, step: stepSeconds };
}
