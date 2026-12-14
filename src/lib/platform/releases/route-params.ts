import { DEFAULT_COMPARISON_HOURS, MAX_COMPARISON_HOURS } from "./compare";

// SHIELD: release tracking — the query parameters the release and feedback
// routes accept, checked. Names and releases are bound into SQL, never
// interpolated; this only bounds them.

export const MAX_NAME_LENGTH = 256;
export const DEFAULT_THRESHOLD_PERCENT = 20;
export const DEFAULT_MIN_CALLS = 50;

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

/** A name (application or release) from a query string: "" when absent, null when invalid. */
export function nameParam(value: string | null): string | null {
	if (value === null || value === "") return "";
	const v = value.trim();
	return v.length <= MAX_NAME_LENGTH && !CONTROL.test(v) ? v : null;
}

/** An integer in range from a query string: the fallback when absent, null when invalid. */
export function intParam(value: string | null, min: number, max: number, fallback: number): number | null {
	if (value === null || value === "") return fallback;
	const n = Number(value);
	return Number.isInteger(n) && n >= min && n <= max ? n : null;
}

export const comparisonHoursParam = (value: string | null) => intParam(value, 1, MAX_COMPARISON_HOURS, DEFAULT_COMPARISON_HOURS);
