// SHIELD: hysteresis and flap detection for threshold rules (after Checkmk's
// "maximum number of check attempts" and flap detection).
//
// A rule fires only after `fireAfter` breaching readings in a row, and an open
// alert resolves only after `resolveAfter` clear readings in a row. With both
// at 1 (the default) a rule acts on its first reading, as it always did.
//
// Every time the rule's alert fires or resolves is a transition. More than
// `flapThreshold` transitions within `flapWindowMinutes` marks the rule
// flapping: its alerts are still raised and resolved, but nothing is sent for
// them. It stops flapping once a whole window passes with no transition. A
// null threshold turns detection off (the default).

export const MAX_STREAK = 20;
export const MAX_FLAP_THRESHOLD = 50;
export const MIN_FLAP_WINDOW_MINUTES = 10;
export const MAX_FLAP_WINDOW_MINUTES = 24 * 60;
/** Transitions kept per rule, whatever the window. */
const MAX_TRANSITIONS = MAX_FLAP_THRESHOLD + 1;

export type HysteresisConfig = {
	fireAfter: number;
	resolveAfter: number;
	flapThreshold: number | null;
	flapWindowMinutes: number;
};

export type HysteresisState = {
	breachStreak: number;
	clearStreak: number;
	transitions: Date[];
	flapping: boolean;
	flappingSince: Date | null;
};

export type HysteresisStep = {
	/** Whether the rule's alert should be open after this reading. */
	firing: boolean;
	/** "fire": raise a new alert; "resolve": close the open one; null: no change. */
	transition: "fire" | "resolve" | null;
	state: HysteresisState;
};

const intOr = (value: unknown, fallback: number, min: number, max: number) =>
	typeof value === "number" && Number.isInteger(value) && value >= min && value <= max ? value : fallback;

/** A rule row's settings, with the defaults for anything missing (rows from before hysteresis). */
export function hysteresisConfig(rule: Partial<Record<keyof HysteresisConfig, unknown>>): HysteresisConfig {
	return {
		fireAfter: intOr(rule.fireAfter, 1, 1, MAX_STREAK),
		resolveAfter: intOr(rule.resolveAfter, 1, 1, MAX_STREAK),
		flapThreshold: rule.flapThreshold === null || rule.flapThreshold === undefined ? null : intOr(rule.flapThreshold, 0, 2, MAX_FLAP_THRESHOLD) || null,
		flapWindowMinutes: intOr(rule.flapWindowMinutes, 60, MIN_FLAP_WINDOW_MINUTES, MAX_FLAP_WINDOW_MINUTES),
	};
}

export function hysteresisState(rule: Partial<Record<keyof HysteresisState, unknown>>): HysteresisState {
	return {
		breachStreak: intOr(rule.breachStreak, 0, 0, Number.MAX_SAFE_INTEGER),
		clearStreak: intOr(rule.clearStreak, 0, 0, Number.MAX_SAFE_INTEGER),
		transitions: Array.isArray(rule.transitions) ? (rule.transitions as unknown[]).filter((d): d is Date => d instanceof Date) : [],
		flapping: rule.flapping === true,
		flappingSince: rule.flappingSince instanceof Date ? rule.flappingSince : null,
	};
}

/** One reading: whether it breached, and whether the rule's alert is open now. Pure. */
export function stepHysteresis(config: HysteresisConfig, state: HysteresisState, breached: boolean, open: boolean, now: Date): HysteresisStep {
	// Streaks are capped so a long-running rule's counters stay small.
	const breachStreak = breached ? Math.min(state.breachStreak + 1, MAX_STREAK) : 0;
	const clearStreak = breached ? 0 : Math.min(state.clearStreak + 1, MAX_STREAK);
	const firing = breached ? open || breachStreak >= config.fireAfter : open && clearStreak < config.resolveAfter;
	const transition = !open && firing ? "fire" : open && !firing ? "resolve" : null;

	const windowStart = now.getTime() - config.flapWindowMinutes * 60_000;
	const transitions = [...state.transitions, ...(transition ? [now] : [])].filter((t) => t.getTime() > windowStart).slice(-MAX_TRANSITIONS);

	let flapping = state.flapping;
	let flappingSince = state.flappingSince;
	if (config.flapThreshold === null) {
		flapping = false;
		flappingSince = null;
	} else if (!flapping && transitions.length > config.flapThreshold) {
		flapping = true;
		flappingSince = now;
	} else if (flapping && !transitions.length) {
		flapping = false;
		flappingSince = null;
	}
	return { firing, transition, state: { breachStreak, clearStreak, transitions, flapping, flappingSince } };
}
