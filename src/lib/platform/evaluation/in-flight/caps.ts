// SHIELD: in-flight evaluation — the caps, as set on the evaluation
// configuration's meta. Pure, so the configuration can validate them without
// loading the budget's database reads.

export type InFlightCaps = { perMinute: number; dailyCalls: number; dailyCostUsd: number };

export const DEFAULT_IN_FLIGHT_CAPS: Readonly<InFlightCaps> = Object.freeze({ perMinute: 60, dailyCalls: 2_000, dailyCostUsd: 0 });
export const MAX_IN_FLIGHT_PER_MINUTE = 1_000;
export const MAX_IN_FLIGHT_DAILY_CALLS = 1_000_000;

export const IN_FLIGHT_META_KEYS = { perMinute: "inFlightPerMinute", dailyCalls: "inFlightDailyLimit", dailyCostUsd: "inFlightDailyCostUsd" } as const;

function bounded(value: unknown, fallback: number, max: number): number {
	if (value === undefined || value === null || value === "") return fallback;
	const n = typeof value === "number" ? value : Number.parseFloat(String(value));
	if (!Number.isFinite(n) || n < 0) return Number.NaN;
	return Math.min(max, n);
}

/** Caps from the configuration's meta. NaN in a field means the stored value is invalid. */
export function parseInFlightCaps(meta: Record<string, unknown>): InFlightCaps {
	return {
		perMinute: Math.floor(bounded(meta[IN_FLIGHT_META_KEYS.perMinute], DEFAULT_IN_FLIGHT_CAPS.perMinute, MAX_IN_FLIGHT_PER_MINUTE)),
		dailyCalls: Math.floor(bounded(meta[IN_FLIGHT_META_KEYS.dailyCalls], DEFAULT_IN_FLIGHT_CAPS.dailyCalls, MAX_IN_FLIGHT_DAILY_CALLS)),
		dailyCostUsd: bounded(meta[IN_FLIGHT_META_KEYS.dailyCostUsd], DEFAULT_IN_FLIGHT_CAPS.dailyCostUsd, 1_000_000),
	};
}

/** Caps with any invalid field back at its default. */
export function resolveInFlightCaps(meta: Record<string, unknown>): InFlightCaps {
	const caps = parseInFlightCaps(meta);
	return {
		perMinute: Number.isNaN(caps.perMinute) ? DEFAULT_IN_FLIGHT_CAPS.perMinute : caps.perMinute,
		dailyCalls: Number.isNaN(caps.dailyCalls) ? DEFAULT_IN_FLIGHT_CAPS.dailyCalls : caps.dailyCalls,
		dailyCostUsd: Number.isNaN(caps.dailyCostUsd) ? DEFAULT_IN_FLIGHT_CAPS.dailyCostUsd : caps.dailyCostUsd,
	};
}

