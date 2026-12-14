// SHIELD: EU AI Act Art. 73 — the reporting deadline of a serious incident.
//
// Pure. The period runs from when the provider or deployer became aware of
// the incident (Art. 73(2)–(4)):
//
//   widespread infringement (Art. 3(61)), or serious and irreversible
//   disruption of critical infrastructure (Art. 3(49)(b))     2 days  73(3)
//   death of a person                                          10 days 73(4)
//   any other serious incident                                 15 days 73(2)
//
// The shortest period that applies wins. An initial, incomplete report stops
// the clock (Art. 73(5)); so does finding it was not a serious incident.
// "Immediately" in each paragraph comes first: the deadline is the latest a
// report may be sent, not a target.

import { DEADLINE_STOPPED, INCIDENT_DEADLINE_DAYS, type IncidentCategory, type IncidentStatus } from "./types";

const DAY_MS = 86_400_000;

export type DeadlineRule = { days: number; basis: "73(2)" | "73(3)" | "73(4)" };

export function deadlineRule(category: IncidentCategory, widespread: boolean): DeadlineRule {
	if (widespread || category === "critical_infrastructure") return { days: INCIDENT_DEADLINE_DAYS.widespreadOrCriticalInfrastructure, basis: "73(3)" };
	if (category === "death") return { days: INCIDENT_DEADLINE_DAYS.death, basis: "73(4)" };
	return { days: INCIDENT_DEADLINE_DAYS.general, basis: "73(2)" };
}

export function reportingDeadline(awareAt: Date, category: IncidentCategory, widespread: boolean): Date {
	return new Date(awareAt.getTime() + deadlineRule(category, widespread).days * DAY_MS);
}

/** The first report sent: the initial one, else the complete one. */
export function firstReportAt(i: { initialReportAt: Date | string | null; reportSentAt: Date | string | null }): number | null {
	const times = [i.initialReportAt, i.reportSentAt].map((v) => (v ? new Date(v).getTime() : NaN)).filter(Number.isFinite);
	return times.length ? Math.min(...times) : null;
}

/** Open past its deadline with no report sent. */
export function isOverdue(i: { status: IncidentStatus; deadlineAt: Date | string; initialReportAt: Date | string | null; reportSentAt: Date | string | null }, now: Date): boolean {
	if (DEADLINE_STOPPED.includes(i.status) || firstReportAt(i) !== null) return false;
	return new Date(i.deadlineAt).getTime() < now.getTime();
}

/** The first report went out after the deadline. */
export function isLate(i: { deadlineAt: Date | string; initialReportAt: Date | string | null; reportSentAt: Date | string | null }): boolean {
	const first = firstReportAt(i);
	return first !== null && first > new Date(i.deadlineAt).getTime();
}

/** Whole days until the deadline (negative once past), for display. */
export function daysLeft(deadlineAt: Date | string, now: Date): number {
	return Math.floor((new Date(deadlineAt).getTime() - now.getTime()) / DAY_MS);
}
