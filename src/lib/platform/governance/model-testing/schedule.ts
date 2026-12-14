// SHIELD: model testing — when each AI system was last validated and when it
// is next due. Pure.
//
// Last validated: the latest signed-off validation's date. Next due: that
// date plus the system's cadence (its own, else the environment's default) —
// or sooner, the revalidate-by date of the earliest material change not yet
// resolved. A material change is resolved when a validation after a material
// change, dated on or after the change, is signed off. Never validated has no
// next due date: it is due now.

import {
	DEFAULT_CADENCE_MONTHS,
	DEFAULT_REVALIDATE_DAYS,
	DUE_SOON_DAYS,
	type Cadence,
	type ScheduleState,
	type SystemSchedule,
	type ValidationDecision,
	type ValidationKind,
	type ValidationStatus,
} from "./types";

const MS_DAY = 86_400_000;

const parseDay = (day: string) => Date.parse(`${day}T00:00:00.000Z`);
export const toDay = (time: number | Date) => new Date(time).toISOString().slice(0, 10);
export const today = (now: Date) => toDay(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

export function addDays(day: string, days: number): string {
	return toDay(parseDay(day) + days * MS_DAY);
}

/** Adds calendar months; the 31st of a shorter month becomes its last day. */
export function addMonths(day: string, months: number): string {
	const [y, m, d] = day.split("-").map(Number);
	const target = new Date(Date.UTC(y, m - 1 + months, 1));
	const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
	return toDay(Date.UTC(target.getUTCFullYear(), target.getUTCMonth(), Math.min(d, last)));
}

export type ScheduleValidation = { id: string; validatedOn: string; kind: ValidationKind; status: ValidationStatus; decision: ValidationDecision | null };
export type ScheduleChange = { id: string; changedOn: string; revalidateBy: string; resolvedAt: string | null };

/** Whether a signed-off validation resolves a material change. */
export function resolves(validation: Pick<ScheduleValidation, "kind" | "status" | "validatedOn">, change: Pick<ScheduleChange, "changedOn">): boolean {
	return validation.status === "signed_off" && validation.kind === "material_change" && validation.validatedOn >= change.changedOn;
}

export const defaultCadence = (): Cadence => ({ months: DEFAULT_CADENCE_MONTHS, revalidateDays: DEFAULT_REVALIDATE_DAYS, custom: false });

export function scheduleFor(validations: ScheduleValidation[], changes: ScheduleChange[], cadence: Cadence, now: Date): SystemSchedule {
	const signed = validations.filter((v) => v.status === "signed_off").sort((a, b) => b.validatedOn.localeCompare(a.validatedOn) || b.id.localeCompare(a.id));
	const last = signed[0] ?? null;
	const open = changes.filter((c) => !c.resolvedAt && !signed.some((v) => resolves(v, c)));
	const earliestChange = open.map((c) => c.revalidateBy).sort()[0] ?? null;
	let nextDue: string | null = null;
	let dueReason: SystemSchedule["dueReason"] = null;
	if (last) {
		nextDue = addMonths(last.validatedOn, cadence.months);
		dueReason = "cadence";
	}
	if (earliestChange && (!nextDue || earliestChange < nextDue)) {
		nextDue = earliestChange;
		dueReason = "material_change";
	}
	const day = today(now);
	let state: ScheduleState;
	if (!last && !nextDue) state = "never";
	else if (nextDue && nextDue < day) state = "overdue";
	else if (!last) state = "never";
	else if (nextDue && nextDue <= addDays(day, DUE_SOON_DAYS)) state = "due_soon";
	else state = "current";
	return {
		lastValidated: last?.validatedOn ?? null,
		lastValidationId: last?.id ?? null,
		lastDecision: last?.decision ?? null,
		nextDue,
		dueReason,
		state,
		openChanges: open.length,
		cadence,
	};
}
