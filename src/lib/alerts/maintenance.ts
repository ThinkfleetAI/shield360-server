import getMessage from "@/constants/messages";
import { isValidKind } from "@/lib/alerts/kinds";
import { isValidTimeZone } from "@/lib/alerts/quiet-hours";

// SHIELD: maintenance windows — Checkmk's scheduled downtimes for alerts.
//
// While a window is on, the alerts it covers are still recorded (and shown in
// the inbox, marked "in maintenance") but nothing is sent for them, unless the
// window lets critical alerts through. A window is either:
//
//   once     from startsAt to endsAt (instants, so time zones do not apply)
//   weekly   on the chosen weekdays from startTime to endTime, wall-clock time
//            in timeZone. An end before the start runs past midnight into the
//            next day ("22:00"–"06:00" on Friday covers Friday night into
//            Saturday morning); the weekday is the day it starts.
//
// Wall-clock times follow daylight saving: a window from 02:00 to 03:00 on the
// night the clocks go forward covers no time at all, and on the night they go
// back it covers the repeated hour twice. A window covers its whole project,
// some of the project's rules, or some kinds of alert.
//
// Everything here is pure, so the recurrence maths can be tested on its own.

export const MAINTENANCE_SCHEDULES = ["once", "weekly"] as const;
export type MaintenanceSchedule = (typeof MAINTENANCE_SCHEDULES)[number];
export const MAINTENANCE_SCOPES = ["project", "rules", "kinds"] as const;
export type MaintenanceScope = (typeof MAINTENANCE_SCOPES)[number];

/** The longest a one-off window may last. */
export const MAX_ONCE_DAYS = 90;
export const MAX_WINDOW_RULES = 50;
export const MAX_WINDOW_KINDS = 50;
export const MAX_WINDOWS_PER_PROJECT = 100;

export type MaintenanceWindowLike = {
	id: string;
	enabled: boolean;
	schedule: string;
	startsAt: Date | null;
	endsAt: Date | null;
	weekdays: number[];
	startTime: string | null;
	endTime: string | null;
	timeZone: string;
	scope: string;
	ruleIds: string[];
	kinds: string[];
	notifyCritical: boolean;
};

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DAY_MS = 86_400_000;

const minutesOf = (hhmm: string | null): number | null => {
	const match = hhmm ? HHMM.exec(hhmm) : null;
	return match ? Number(match[1]) * 60 + Number(match[2]) : null;
};

type LocalParts = { year: number; month: number; day: number; minutes: number; weekday: number };

/** The wall-clock date, minute of the day and weekday (0 Sunday) at `at` in `timeZone`. */
export function localParts(at: Date, timeZone: string): LocalParts {
	const parts = new Intl.DateTimeFormat("en-GB", {
		timeZone,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
		hourCycle: "h23",
	}).formatToParts(at);
	const get = (type: string) => Number(parts.find((p) => p.type === type)?.value || 0);
	const year = get("year");
	const month = get("month");
	const day = get("day");
	return { year, month, day, minutes: get("hour") * 60 + get("minute"), weekday: new Date(Date.UTC(year, month - 1, day)).getUTCDay() };
}

/** How far `timeZone` is ahead of UTC at `at`, in milliseconds. */
function offsetAt(at: Date, timeZone: string): number {
	const p = localParts(at, timeZone);
	const asUtc = Date.UTC(p.year, p.month - 1, p.day, Math.floor(p.minutes / 60), p.minutes % 60);
	return asUtc - Math.floor(at.getTime() / 60_000) * 60_000;
}

/**
 * The instant a wall-clock time happens in `timeZone`. A time skipped when the
 * clocks go forward is read with the offset from before the change, which
 * lands just after the gap; a repeated time is its first occurrence.
 */
export function zonedTime(year: number, month: number, day: number, minutes: number, timeZone: string): Date {
	const naive = Date.UTC(year, month - 1, day, Math.floor(minutes / 60), minutes % 60);
	const before = offsetAt(new Date(naive - DAY_MS / 2), timeZone);
	const after = offsetAt(new Date(naive + DAY_MS / 2), timeZone);
	// Try the earlier offset first, so a repeated hour resolves to its first pass.
	for (const offset of before >= after ? [before, after] : [after, before]) {
		const candidate = new Date(naive - offset);
		const back = localParts(candidate, timeZone);
		if (back.minutes === minutes && back.day === day) return candidate;
	}
	return new Date(naive - before);
}

const addDays = (p: { year: number; month: number; day: number }, days: number) => {
	const d = new Date(Date.UTC(p.year, p.month - 1, p.day + days));
	return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
};

/** Whether the window is on at `at`. A disabled or malformed window never is. */
export function isWindowActive(window: MaintenanceWindowLike, at: Date): boolean {
	return activeUntil(window, at) !== null;
}

/** When the occurrence of the window that `at` falls in ends, or null when `at` is outside it. */
export function activeUntil(window: MaintenanceWindowLike, at: Date): Date | null {
	if (!window.enabled) return null;
	if (window.schedule === "once") {
		if (!window.startsAt || !window.endsAt) return null;
		return at >= window.startsAt && at < window.endsAt ? window.endsAt : null;
	}
	if (window.schedule !== "weekly") return null;
	const start = minutesOf(window.startTime);
	const end = minutesOf(window.endTime);
	if (start === null || end === null || start === end || !isValidTimeZone(window.timeZone)) return null;
	const local = localParts(at, window.timeZone);
	const days = new Set(window.weekdays);
	if (start < end) {
		if (!days.has(local.weekday) || local.minutes < start || local.minutes >= end) return null;
		return zonedTime(local.year, local.month, local.day, end, window.timeZone);
	}
	// Past midnight: the evening part on a chosen day, or the morning after one.
	if (days.has(local.weekday) && local.minutes >= start) {
		const next = addDays(local, 1);
		return zonedTime(next.year, next.month, next.day, end, window.timeZone);
	}
	if (days.has((local.weekday + 6) % 7) && local.minutes < end) {
		return zonedTime(local.year, local.month, local.day, end, window.timeZone);
	}
	return null;
}

/** The next time the window starts after `from`, or null when it never will. */
export function nextStart(window: MaintenanceWindowLike, from: Date): Date | null {
	if (!window.enabled) return null;
	if (window.schedule === "once") return window.startsAt && window.startsAt > from ? window.startsAt : null;
	const start = minutesOf(window.startTime);
	if (start === null || !window.weekdays.length || !isValidTimeZone(window.timeZone)) return null;
	const local = localParts(from, window.timeZone);
	for (let offset = 0; offset <= 8; offset += 1) {
		const date = addDays(local, offset);
		const weekday = new Date(Date.UTC(date.year, date.month - 1, date.day)).getUTCDay();
		if (!window.weekdays.includes(weekday)) continue;
		const candidate = zonedTime(date.year, date.month, date.day, start, window.timeZone);
		if (candidate > from) return candidate;
	}
	return null;
}

/** Whether the window covers an alert from this rule (null for an emitted alert) of this kind. */
export function windowCovers(window: Pick<MaintenanceWindowLike, "scope" | "ruleIds" | "kinds">, target: { ruleId: string | null; kind: string }): boolean {
	if (window.scope === "project") return true;
	if (window.scope === "rules") return !!target.ruleId && window.ruleIds.includes(target.ruleId);
	if (window.scope === "kinds") return window.kinds.includes(target.kind);
	return false;
}

/**
 * The window that holds back a notification of this alert at `at`, or null.
 * A window that lets critical alerts through does not hold a critical one.
 */
export function holdingWindow<W extends MaintenanceWindowLike>(
	windows: W[],
	target: { ruleId: string | null; kind: string; severity: string },
	at: Date
): W | null {
	return (
		windows.find(
			(w) => !(w.notifyCritical && target.severity === "critical") && windowCovers(w, target) && isWindowActive(w, at)
		) || null
	);
}

// ------------------------------------------------------------- validation

export type MaintenanceWindowInput = {
	name: string;
	reason: string;
	enabled: boolean;
	schedule: MaintenanceSchedule;
	startsAt: Date | null;
	endsAt: Date | null;
	weekdays: number[];
	startTime: string | null;
	endTime: string | null;
	timeZone: string;
	scope: MaintenanceScope;
	ruleIds: string[];
	kinds: string[];
	notifyCritical: boolean;
};

const ID = /^[A-Za-z0-9_-]{1,64}$/;

const dateOf = (value: unknown): Date | null => {
	if (typeof value !== "string" || value.length > 40) return null;
	const date = new Date(value);
	return Number.isNaN(date.getTime()) ? null : date;
};

/**
 * A window from a request body. On update (`existing` given) anything left
 * out keeps its current value. A new one-off window must not have ended yet.
 */
export function parseWindowInput(body: unknown, existing?: MaintenanceWindowInput, now = new Date()): [string | null, MaintenanceWindowInput | null] {
	const m = getMessage();
	if (!body || typeof body !== "object" || Array.isArray(body)) return [m.ALERT_INVALID_BODY, null];
	const raw = body as Record<string, unknown>;
	const pick = <K extends keyof MaintenanceWindowInput>(key: K, fallback: unknown) => (raw[key] === undefined ? (existing ? existing[key] : fallback) : raw[key]);

	const name = pick("name", "");
	if (typeof name !== "string" || !name.trim() || name.trim().length > 120) return [m.ALERT_MAINTENANCE_NAME_REQUIRED, null];
	const reason = pick("reason", "");
	if (typeof reason !== "string" || !reason.trim() || reason.trim().length > 500) return [m.ALERT_MAINTENANCE_REASON_REQUIRED, null];
	const enabled = pick("enabled", true);
	if (typeof enabled !== "boolean") return [m.ALERT_RULE_INVALID_ENABLED, null];
	const notifyCritical = pick("notifyCritical", false);
	if (typeof notifyCritical !== "boolean") return [m.ALERT_MAINTENANCE_INVALID_CRITICAL, null];

	const schedule = pick("schedule", "");
	if (!(MAINTENANCE_SCHEDULES as readonly unknown[]).includes(schedule)) return [m.ALERT_MAINTENANCE_INVALID_SCHEDULE, null];
	let startsAt: Date | null = null;
	let endsAt: Date | null = null;
	let weekdays: number[] = [];
	let startTime: string | null = null;
	let endTime: string | null = null;
	const timeZone = pick("timeZone", "UTC");
	if (!isValidTimeZone(timeZone)) return [m.ALERT_MAINTENANCE_INVALID_TIME_ZONE, null];

	if (schedule === "once") {
		const rawStart = raw.startsAt === undefined ? existing?.startsAt?.toISOString() : raw.startsAt;
		const rawEnd = raw.endsAt === undefined ? existing?.endsAt?.toISOString() : raw.endsAt;
		startsAt = dateOf(rawStart);
		endsAt = dateOf(rawEnd);
		if (!startsAt || !endsAt || endsAt <= startsAt) return [m.ALERT_MAINTENANCE_INVALID_RANGE, null];
		if (endsAt.getTime() - startsAt.getTime() > MAX_ONCE_DAYS * DAY_MS) return [m.ALERT_MAINTENANCE_TOO_LONG(MAX_ONCE_DAYS), null];
		const changed = raw.endsAt !== undefined || !existing;
		if (changed && endsAt <= now) return [m.ALERT_MAINTENANCE_ENDED, null];
	} else {
		const days = pick("weekdays", []);
		if (!Array.isArray(days) || !days.length || days.length > 7 || !days.every((d) => Number.isInteger(d) && d >= 0 && d <= 6)) {
			return [m.ALERT_MAINTENANCE_INVALID_WEEKDAYS, null];
		}
		weekdays = Array.from(new Set(days as number[])).sort((a, b) => a - b);
		startTime = pick("startTime", null) as string | null;
		endTime = pick("endTime", null) as string | null;
		if (typeof startTime !== "string" || typeof endTime !== "string" || !HHMM.test(startTime) || !HHMM.test(endTime) || startTime === endTime) {
			return [m.ALERT_MAINTENANCE_INVALID_TIMES, null];
		}
	}

	const scope = pick("scope", "project");
	if (!(MAINTENANCE_SCOPES as readonly unknown[]).includes(scope)) return [m.ALERT_MAINTENANCE_INVALID_SCOPE, null];
	let ruleIds: string[] = [];
	let kinds: string[] = [];
	if (scope === "rules") {
		const ids = pick("ruleIds", []);
		if (!Array.isArray(ids) || !ids.length || ids.length > MAX_WINDOW_RULES || !ids.every((id) => typeof id === "string" && ID.test(id))) {
			return [m.ALERT_MAINTENANCE_INVALID_RULES(MAX_WINDOW_RULES), null];
		}
		ruleIds = Array.from(new Set(ids as string[]));
	}
	if (scope === "kinds") {
		const list = pick("kinds", []);
		if (!Array.isArray(list) || !list.length || list.length > MAX_WINDOW_KINDS || !list.every(isValidKind)) {
			return [m.ALERT_MAINTENANCE_INVALID_KINDS(MAX_WINDOW_KINDS), null];
		}
		kinds = Array.from(new Set(list as string[]));
	}

	return [
		null,
		{
			name: name.trim(),
			reason: reason.trim(),
			enabled,
			schedule: schedule as MaintenanceSchedule,
			startsAt,
			endsAt,
			weekdays,
			startTime,
			endTime,
			timeZone: timeZone as string,
			scope: scope as MaintenanceScope,
			ruleIds,
			kinds,
			notifyCritical,
		},
	];
}
