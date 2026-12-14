import type { DetectorId } from "./types";

// SHIELD: AI Defense — what people miss: the detectors' thresholds, per
// environment. Client-safe and pure: the settings screen and the scan read
// the same defaults and bounds.
//
// Each environment keeps only what it changed (overrides); everything else is
// the default. A stored value outside its bounds, or a field this version
// does not know, is ignored rather than trusted, so a bad row can never make
// a detector fire on everything or on nothing. The bounds keep each value
// where the detector still means what its sentence says, and never below
// what the query already filters on (queries.ts HAVING clauses).

export const DEFAULT_THRESHOLDS = {
	credential_stuffing: { minFailures: 100, minNetworks: 20, maxPerNetwork: 10, minFailureRatio: 0.6 },
	object_enumeration: { minIds: 50, minRefusedRatio: 0.3, minSequentialShare: 0.8 },
	gradual_exfiltration: { minBytes: 100 * 1024 * 1024, minHours: 6, overP95: 10, minActors: 5 },
	new_endpoint: { minRequests: 20 },
	new_destination: { minRequests: 5 },
	route_drift: { errorRateJump: 0.2, minErrors: 20, latencyFactor: 3, bytesFactor: 3 },
} as const;

type Widen<T> = { -readonly [K in keyof T]: number };
export type MissedThresholds = { [D in DetectorId]: Widen<(typeof DEFAULT_THRESHOLDS)[D]> };
export type ThresholdOverrides = { [D in DetectorId]?: Partial<MissedThresholds[D]> };

type Bound = { min: number; max: number; integer: boolean };
const int = (min: number, max: number): Bound => ({ min, max, integer: true });
const ratio = (min = 0.05, max = 1): Bound => ({ min, max, integer: false });
const factor = (min = 1.5, max = 100): Bound => ({ min, max, integer: false });

export const THRESHOLD_BOUNDS: { [D in DetectorId]: { [K in keyof MissedThresholds[D]]: Bound } } = {
	credential_stuffing: { minFailures: int(20, 1_000_000), minNetworks: int(5, 100_000), maxPerNetwork: int(1, 1000), minFailureRatio: ratio(0.2, 1) },
	object_enumeration: { minIds: int(20, 100_000), minRefusedRatio: ratio(0.05, 1), minSequentialShare: ratio(0.3, 1) },
	gradual_exfiltration: { minBytes: int(1024 * 1024, 1024 ** 4), minHours: int(1, 24), overP95: factor(2, 1000), minActors: int(2, 100_000) },
	new_endpoint: { minRequests: int(1, 1_000_000) },
	new_destination: { minRequests: int(1, 1_000_000) },
	route_drift: { errorRateJump: ratio(0.05, 1), minErrors: int(1, 1_000_000), latencyFactor: factor(), bytesFactor: factor() },
};

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

export function withinBounds(bound: Bound, v: unknown): v is number {
	return typeof v === "number" && Number.isFinite(v) && v >= bound.min && v <= bound.max && (!bound.integer || Number.isInteger(v));
}

/** The thresholds in force: the defaults, with each valid stored override. Never throws. */
export function resolveThresholds(stored: unknown): MissedThresholds {
	const out = JSON.parse(JSON.stringify(DEFAULT_THRESHOLDS)) as MissedThresholds;
	if (!isObject(stored)) return out;
	for (const detector of Object.keys(THRESHOLD_BOUNDS) as DetectorId[]) {
		const given = stored[detector];
		if (!isObject(given)) continue;
		const bounds = THRESHOLD_BOUNDS[detector] as Record<string, Bound>;
		for (const [field, bound] of Object.entries(bounds)) if (withinBounds(bound, given[field])) (out[detector] as Record<string, number>)[field] = given[field] as number;
	}
	return out;
}

/** Only what differs from the defaults: what is stored. */
export function overridesOf(thresholds: MissedThresholds): ThresholdOverrides {
	const out: Record<string, Record<string, number>> = {};
	for (const detector of Object.keys(DEFAULT_THRESHOLDS) as DetectorId[]) {
		const defaults = DEFAULT_THRESHOLDS[detector] as Record<string, number>;
		for (const [field, value] of Object.entries(thresholds[detector] as Record<string, number>)) {
			if (defaults[field] === value) continue;
			(out[detector] ??= {})[field] = value;
		}
	}
	return out as ThresholdOverrides;
}

export type ThresholdParse = { ok: true; thresholds: MissedThresholds } | { ok: false; field: string };

/**
 * A settings save: { thresholds: { <detector>: { <field>: number } } }, every
 * part optional (what is left out keeps its default). Strict: an unknown
 * detector or field, or a value outside its bounds, is refused by name.
 */
export function parseThresholdsInput(body: unknown): ThresholdParse {
	if (!isObject(body) || !isObject(body.thresholds)) return { ok: false, field: "thresholds" };
	const out = JSON.parse(JSON.stringify(DEFAULT_THRESHOLDS)) as MissedThresholds;
	for (const [detector, given] of Object.entries(body.thresholds)) {
		const bounds = (THRESHOLD_BOUNDS as Record<string, Record<string, Bound>>)[detector];
		if (!bounds || !isObject(given)) return { ok: false, field: detector.slice(0, 40) };
		for (const [field, value] of Object.entries(given)) {
			const bound = bounds[field];
			if (!bound || !withinBounds(bound, value)) return { ok: false, field: `${detector}.${field}`.slice(0, 80) };
			(out[detector as DetectorId] as Record<string, number>)[field] = value as number;
		}
	}
	return { ok: true, thresholds: out };
}
