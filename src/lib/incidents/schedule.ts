import getMessage from "@/constants/messages";
import { INCIDENT_LIMITS } from "@/lib/incidents/shared";

// SHIELD: on-call schedules — a simple rotation with overrides. Pure.
//
// Participants take turns of `rotationDays` (7 is weekly), the first turn
// starting at `rotationStart`; the order wraps. An override puts someone else
// on call from its start to its end; when overrides overlap, the one created
// last wins. Handoffs are instants: `timeZone` is how the schedule is shown.

const DAY_MS = 86_400_000;
const ID = /^[A-Za-z0-9_-]{1,64}$/;

export type ScheduleLike = { rotationStart: Date; rotationDays: number; participants: string[] };
export type OverrideLike = { id?: string; userId: string; startsAt: Date; endsAt: Date; createdAt?: Date };
export type OnCall = { userId: string; until: Date | null; override: boolean };

/** Who is on call at `at`, and until when; null when nobody is. */
export function onCallAt(schedule: ScheduleLike, overrides: OverrideLike[], at: Date): OnCall | null {
	const active = overrides
		.filter((o) => o.startsAt <= at && at < o.endsAt)
		.sort((a, b) => (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0));
	if (active.length) return { userId: active[0].userId, until: active[0].endsAt, override: true };
	const people = schedule.participants.filter(Boolean);
	if (!people.length) return null;
	const turnMs = Math.max(1, schedule.rotationDays) * DAY_MS;
	const elapsed = at.getTime() - schedule.rotationStart.getTime();
	const turn = Math.floor(elapsed / turnMs);
	const index = ((turn % people.length) + people.length) % people.length;
	const turnEnds = new Date(schedule.rotationStart.getTime() + (turn + 1) * turnMs);
	// An override starting before this turn ends cuts it short.
	const nextOverride = overrides.filter((o) => o.startsAt > at && o.startsAt < turnEnds).sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime())[0];
	return { userId: people[index], until: nextOverride ? nextOverride.startsAt : turnEnds, override: false };
}

export type ScheduleInput = { name: string; timeZone: string; rotationStart: Date; rotationDays: number; participants: string[] };

type Result<T> = [string | null, T | null];

export function isTimeZone(value: unknown): value is string {
	if (typeof value !== "string" || !value || value.length > 64) return false;
	try {
		new Intl.DateTimeFormat("en-US", { timeZone: value });
		return true;
	} catch {
		return false;
	}
}

/** A schedule from a request body; on update, anything left out keeps its value. */
export function parseScheduleInput(body: unknown, existing?: ScheduleInput): Result<ScheduleInput> {
	const m = getMessage();
	if (!body || typeof body !== "object" || Array.isArray(body)) return [m.ALERT_INVALID_BODY, null];
	const raw = body as Record<string, unknown>;
	const name = raw.name === undefined && existing ? existing.name : typeof raw.name === "string" ? raw.name.trim() : "";
	if (!name || name.length > 120) return [m.ONCALL_SCHEDULE_NAME_REQUIRED, null];
	const timeZone = raw.timeZone === undefined ? existing?.timeZone ?? "UTC" : raw.timeZone;
	if (!isTimeZone(timeZone)) return [m.ONCALL_SCHEDULE_INVALID_ZONE, null];
	let rotationStart = existing?.rotationStart ?? null;
	if (raw.rotationStart !== undefined || !existing) {
		const value = typeof raw.rotationStart === "string" && raw.rotationStart.length <= 40 ? new Date(raw.rotationStart) : null;
		if (!value || Number.isNaN(value.getTime())) return [m.ONCALL_SCHEDULE_INVALID_START, null];
		rotationStart = value;
	}
	const rawDays = raw.rotationDays === undefined ? existing?.rotationDays ?? 7 : raw.rotationDays;
	if (typeof rawDays !== "number" || !Number.isInteger(rawDays) || rawDays < INCIDENT_LIMITS.minRotationDays || rawDays > INCIDENT_LIMITS.maxRotationDays) {
		return [m.ONCALL_SCHEDULE_INVALID_DAYS(INCIDENT_LIMITS.minRotationDays, INCIDENT_LIMITS.maxRotationDays), null];
	}
	const participants = raw.participants === undefined ? existing?.participants ?? [] : raw.participants;
	if (
		!Array.isArray(participants) ||
		participants.length > INCIDENT_LIMITS.maxParticipants ||
		!participants.every((id) => typeof id === "string" && ID.test(id))
	) {
		return [m.ONCALL_SCHEDULE_INVALID_PARTICIPANTS(INCIDENT_LIMITS.maxParticipants), null];
	}
	return [null, { name, timeZone, rotationStart: rotationStart!, rotationDays: rawDays, participants: participants as string[] }];
}

export type OverrideInput = { userId: string; startsAt: Date; endsAt: Date };

export function parseOverrideInput(body: unknown, now = new Date()): Result<OverrideInput> {
	const m = getMessage();
	if (!body || typeof body !== "object" || Array.isArray(body)) return [m.ALERT_INVALID_BODY, null];
	const raw = body as Record<string, unknown>;
	if (typeof raw.userId !== "string" || !ID.test(raw.userId)) return [m.ONCALL_OVERRIDE_INVALID_USER, null];
	const date = (v: unknown) => (typeof v === "string" && v.length <= 40 ? new Date(v) : null);
	const startsAt = date(raw.startsAt);
	const endsAt = date(raw.endsAt);
	if (!startsAt || !endsAt || Number.isNaN(startsAt.getTime()) || Number.isNaN(endsAt.getTime()) || endsAt <= startsAt || endsAt <= now) {
		return [m.ONCALL_OVERRIDE_INVALID_TIMES(INCIDENT_LIMITS.maxOverrideDays), null];
	}
	if (endsAt.getTime() - startsAt.getTime() > INCIDENT_LIMITS.maxOverrideDays * DAY_MS) {
		return [m.ONCALL_OVERRIDE_INVALID_TIMES(INCIDENT_LIMITS.maxOverrideDays), null];
	}
	return [null, { userId: raw.userId, startsAt, endsAt }];
}
