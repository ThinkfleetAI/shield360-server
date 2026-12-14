import type { Severity, Signal, SignalAction, SignalCode } from "./types";

// SHIELD: email safety — one place that turns a finding into a signal, so
// every check weighs the same severity the same way.

export const POINTS: Record<Severity, number> = { info: 0, low: 6, medium: 15, high: 30, critical: 60 };

export function signal(code: SignalCode, severity: Severity, text: string, action: SignalAction, link?: number): Signal {
	return { code, severity, points: POINTS[severity], text, action, ...(link === undefined ? {} : { link }) };
}
