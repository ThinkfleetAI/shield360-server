// SHIELD: managed tiers — Watch, Guard and Guard+, and the response targets
// they give a provider's findings. Pure and client-safe, so the settings
// screen offers exactly what the server accepts.
//
//   watch       triage and findings in business hours; advise only; no target
//   guard       response targets (critical 4 h, high 1 business day); actions
//               the provider proposes and the organisation approves
//   guard_plus  tighter targets (critical 30 min, high 4 h); plus playbooks the
//               organisation pre-approved, which the provider may trigger
//
// A target is the time to the provider's first response, counted round the
// clock or in business hours (09:00 to 17:00, Monday to Friday, in the
// organisation's time zone; one business day is 8 business hours). The grant
// may replace any severity's target, or set none for it.

import type { FindingSeverity } from "@/lib/managed/policy";

export const MANAGED_TIERS = ["watch", "guard", "guard_plus"] as const;
export type ManagedTier = (typeof MANAGED_TIERS)[number];

export const isManagedTier = (value: unknown): value is ManagedTier => typeof value === "string" && (MANAGED_TIERS as readonly string[]).includes(value);
/** A stored tier, read leniently: anything unknown is the narrowest. */
export const tierOf = (value: unknown): ManagedTier => (isManagedTier(value) ? value : "watch");

/** Whether the provider may propose actions for the organisation to approve. */
export const tierMayPropose = (tier: ManagedTier) => tier === "guard" || tier === "guard_plus";
/** Whether the provider may trigger playbooks the organisation pre-approved. */
export const tierMayRunPlaybooks = (tier: ManagedTier) => tier === "guard_plus";

export type ResponseTarget = { minutes: number; businessHours: boolean };
export const TARGET_SEVERITIES = ["critical", "high", "medium", "low"] as const;
export type TargetSeverity = (typeof TARGET_SEVERITIES)[number];
export type ResponseTargets = Record<TargetSeverity, ResponseTarget | null>;

export const BUSINESS_DAY_MINUTES = 8 * 60;
export const BUSINESS_START_HOUR = 9;
export const BUSINESS_END_HOUR = 17;
export const TARGET_MIN_MINUTES = 5;
export const TARGET_MAX_MINUTES = 30 * 24 * 60;

const NONE: ResponseTargets = { critical: null, high: null, medium: null, low: null };

export const TIER_DEFAULT_TARGETS: Record<ManagedTier, ResponseTargets> = {
	watch: NONE,
	guard: { critical: { minutes: 4 * 60, businessHours: false }, high: { minutes: BUSINESS_DAY_MINUTES, businessHours: true }, medium: null, low: null },
	guard_plus: { critical: { minutes: 30, businessHours: false }, high: { minutes: 4 * 60, businessHours: false }, medium: null, low: null },
};

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

function readTarget(value: unknown): ResponseTarget | null | undefined {
	if (value === null) return null;
	if (!isObject(value)) return undefined;
	const minutes = value.minutes;
	if (typeof minutes !== "number" || !Number.isInteger(minutes) || minutes < TARGET_MIN_MINUTES || minutes > TARGET_MAX_MINUTES) return undefined;
	if (value.businessHours !== undefined && typeof value.businessHours !== "boolean") return undefined;
	return { minutes, businessHours: value.businessHours === true };
}

/**
 * Reads a grant's target overrides: `{ critical?: { minutes, businessHours? } | null, … }`.
 * A severity left out keeps the tier's target; null sets none. Undefined
 * when malformed. `null` (the whole value) clears every override.
 */
export function parseResponseTargets(value: unknown): Partial<ResponseTargets> | null | undefined {
	if (value === null) return null;
	if (!isObject(value)) return undefined;
	const out: Partial<ResponseTargets> = {};
	for (const key of Object.keys(value)) {
		if (!(TARGET_SEVERITIES as readonly string[]).includes(key)) return undefined;
		const target = readTarget(value[key]);
		if (target === undefined) return undefined;
		out[key as TargetSeverity] = target;
	}
	return out;
}

/** The targets a grant gives: its tier's, with its own overrides on top. Watch gives none, overrides or not. */
export function effectiveTargets(tier: ManagedTier, overrides: unknown): ResponseTargets {
	if (tier === "watch") return NONE;
	const parsed = parseResponseTargets(overrides) ?? {};
	return { ...TIER_DEFAULT_TARGETS[tier], ...parsed };
}

export function targetFor(tier: ManagedTier, overrides: unknown, severity: FindingSeverity | string): ResponseTarget | null {
	if (!(TARGET_SEVERITIES as readonly string[]).includes(severity)) return null;
	return effectiveTargets(tier, overrides)[severity as TargetSeverity];
}

// ------------------------------------------------------------ business hours

const WEEKDAYS: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
const formatters = new Map<string, Intl.DateTimeFormat>();

function zoneOrUtc(zone: string | null | undefined): string {
	if (!zone) return "UTC";
	try {
		new Intl.DateTimeFormat("en-US", { timeZone: zone });
		return zone;
	} catch {
		return "UTC";
	}
}

/** The local weekday and minute of the day at `at` in `zone`. */
function localClock(at: Date, zone: string): { weekday: number; minute: number } {
	let format = formatters.get(zone);
	if (!format) {
		format = new Intl.DateTimeFormat("en-US", { timeZone: zone, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
		formatters.set(zone, format);
	}
	const parts = format.formatToParts(at);
	const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
	const hour = Number(get("hour")) % 24;
	return { weekday: WEEKDAYS[get("weekday")] ?? 0, minute: hour * 60 + Number(get("minute")) };
}

const START = BUSINESS_START_HOUR * 60;
const END = BUSINESS_END_HOUR * 60;
const isWorkday = (weekday: number) => weekday >= 1 && weekday <= 5;

/**
 * `minutes` business minutes after `start` (09:00–17:00, Monday to Friday, in
 * `zone`). Time outside business hours does not count: a request made on a
 * Friday evening starts counting on Monday at 09:00.
 */
export function addBusinessMinutes(start: Date, minutes: number, zone?: string | null): Date {
	const tz = zoneOrUtc(zone);
	let at = new Date(Math.floor(start.getTime() / 60_000) * 60_000);
	let remaining = Math.max(0, Math.floor(minutes));
	// Bounded: each turn either spends business time or jumps to the next opening.
	for (let guard = 0; guard < 10_000; guard++) {
		const { weekday, minute } = localClock(at, tz);
		if (!isWorkday(weekday) || minute >= END) {
			// To 09:00 on the next day; the loop skips a weekend one day at a time.
			at = new Date(at.getTime() + (24 * 60 - minute + START) * 60_000);
			continue;
		}
		if (minute < START) {
			at = new Date(at.getTime() + (START - minute) * 60_000);
			continue;
		}
		if (remaining === 0) return at;
		const spend = Math.min(remaining, END - minute);
		at = new Date(at.getTime() + spend * 60_000);
		remaining -= spend;
		if (remaining === 0) return at;
	}
	return at;
}

/** When a response is due for a finding opened at `openedAt`, or null without a target. */
export function dueAtFor(openedAt: Date, target: ResponseTarget | null, zone?: string | null): Date | null {
	if (!target) return null;
	return target.businessHours ? addBusinessMinutes(openedAt, target.minutes, zone) : new Date(openedAt.getTime() + target.minutes * 60_000);
}

export type DueState =
	| { kind: "none" }
	| { kind: "responded"; minutes: number; met: boolean | null }
	| { kind: "due"; minutes: number }
	| { kind: "overdue"; minutes: number };

/** Where a finding stands against its target: responded (and whether in time), due in, or overdue by. */
export function dueState(finding: { createdAt: Date; dueAt: Date | null; firstResponseAt: Date | null; closed?: boolean }, now = new Date()): DueState {
	if (finding.firstResponseAt) {
		const minutes = Math.max(0, Math.round((finding.firstResponseAt.getTime() - finding.createdAt.getTime()) / 60_000));
		return { kind: "responded", minutes, met: finding.dueAt ? finding.firstResponseAt.getTime() <= finding.dueAt.getTime() : null };
	}
	if (!finding.dueAt || finding.closed) return { kind: "none" };
	const left = Math.round((finding.dueAt.getTime() - now.getTime()) / 60_000);
	return left >= 0 ? { kind: "due", minutes: left } : { kind: "overdue", minutes: -left };
}
