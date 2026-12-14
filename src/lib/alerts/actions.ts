import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { AlertError, type AlertScope } from "@/lib/alerts/scope";
import { toAlertView } from "@/lib/alerts/service";
import type { AlertView } from "@/lib/alerts/shared";

// SHIELD: alert silences — what people do to alerts in the inbox, after
// Checkmk's acknowledgements:
//
//   acknowledge     "someone is on it". Optionally until a time, after which
//                   it lapses and the alert is open again; and sticky or not —
//                   a non-sticky acknowledgement (the default) is cleared when
//                   the alert's severity rises (store.countRepeat).
//   unacknowledge   take it back.
//   snooze          send nothing about it (no repeats, no escalation) until a
//                   time, at most MAX_SNOOZE_DAYS ahead.
//   bulk            any of these for up to MAX_BULK alerts at once.
//
// Every write names the caller's organisation and project (organisation-wide
// alerts included), so an id from elsewhere is simply not found.

export const MAX_SNOOZE_DAYS = 30;
export const MAX_ACK_DAYS = 30;
export const MAX_BULK = 100;
export const MIN_SNOOZE_MINUTES = 5;

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const DAY_MS = 86_400_000;

const inProject = (scope: Pick<AlertScope, "organisationId" | "projectId">) => ({
	organisationId: scope.organisationId,
	OR: [{ projectId: scope.projectId }, { projectId: null }],
});

export type AckOptions = { sticky: boolean; until: Date | null };

const futureDate = (value: unknown, now: Date, maxDays: number): Date | null | "invalid" => {
	if (value === undefined || value === null) return null;
	if (typeof value !== "string" || value.length > 40) return "invalid";
	const date = new Date(value);
	if (Number.isNaN(date.getTime()) || date <= now || date.getTime() - now.getTime() > maxDays * DAY_MS) return "invalid";
	return date;
};

/** The acknowledgement's options from a request body; an empty body is a plain acknowledgement. */
export function parseAckOptions(body: unknown, now = new Date()): [string | null, AckOptions | null] {
	const m = getMessage();
	if (body === null || body === undefined) return [null, { sticky: false, until: null }];
	if (typeof body !== "object" || Array.isArray(body)) return [m.ALERT_INVALID_BODY, null];
	const raw = body as Record<string, unknown>;
	if (raw.sticky !== undefined && typeof raw.sticky !== "boolean") return [m.ALERT_ACK_INVALID_STICKY, null];
	const until = futureDate(raw.expiresAt, now, MAX_ACK_DAYS);
	if (until === "invalid") return [m.ALERT_ACK_INVALID_EXPIRY(MAX_ACK_DAYS), null];
	return [null, { sticky: raw.sticky === true, until }];
}

/** When a snooze ends, from `until` (a time) or `minutes`. */
export function parseSnooze(body: unknown, now = new Date()): [string | null, Date | null] {
	const m = getMessage();
	if (!body || typeof body !== "object" || Array.isArray(body)) return [m.ALERT_INVALID_BODY, null];
	const raw = body as Record<string, unknown>;
	if (raw.minutes !== undefined) {
		const minutes = raw.minutes;
		if (typeof minutes !== "number" || !Number.isInteger(minutes) || minutes < MIN_SNOOZE_MINUTES || minutes > MAX_SNOOZE_DAYS * 24 * 60) {
			return [m.ALERT_SNOOZE_INVALID(MAX_SNOOZE_DAYS), null];
		}
		return [null, new Date(now.getTime() + minutes * 60_000)];
	}
	const until = futureDate(raw.until, now, MAX_SNOOZE_DAYS);
	if (!until || until === "invalid") return [m.ALERT_SNOOZE_INVALID(MAX_SNOOZE_DAYS), null];
	return [null, until];
}

function requireIds(ids: unknown): string[] {
	const m = getMessage();
	if (!Array.isArray(ids) || !ids.length || ids.length > MAX_BULK || !ids.every((id) => typeof id === "string" && ID.test(id))) {
		throw new AlertError(m.ALERT_BULK_INVALID_IDS(MAX_BULK), 400);
	}
	return Array.from(new Set(ids as string[]));
}

async function views(scope: AlertScope, ids: string[]): Promise<AlertView[]> {
	const rows = await prisma.alertEvent.findMany({
		where: { id: { in: ids }, ...inProject(scope) },
		include: { deliveries: { select: { status: true } } },
	});
	return rows.map(toAlertView);
}

async function found(scope: AlertScope, ids: string[]): Promise<string[]> {
	const rows = await prisma.alertEvent.findMany({ where: { id: { in: ids }, ...inProject(scope) }, select: { id: true } });
	return rows.map((r) => r.id);
}

export async function acknowledgeAlerts(scope: AlertScope, ids: string[], options: AckOptions, now = new Date()): Promise<string[]> {
	const hit = await found(scope, ids);
	if (!hit.length) return [];
	const where = { id: { in: hit }, organisationId: scope.organisationId };
	// Who acknowledged it first, and when, is kept; the options can be changed.
	await prisma.alertEvent.updateMany({
		where: { ...where, acknowledgedAt: null },
		data: { acknowledgedAt: now, acknowledgedByUserId: scope.userId, acknowledgedByEmail: scope.email || null },
	});
	await prisma.alertEvent.updateMany({ where, data: { acknowledgedSticky: options.sticky, acknowledgedUntil: options.until } });
	return hit;
}

export async function unacknowledgeAlerts(scope: AlertScope, ids: string[]): Promise<string[]> {
	const hit = await found(scope, ids);
	if (!hit.length) return [];
	await prisma.alertEvent.updateMany({
		where: { id: { in: hit }, organisationId: scope.organisationId },
		data: { acknowledgedAt: null, acknowledgedByUserId: null, acknowledgedByEmail: null, acknowledgedUntil: null, acknowledgedSticky: false },
	});
	return hit;
}

export async function snoozeAlerts(scope: AlertScope, ids: string[], until: Date | null): Promise<string[]> {
	const hit = await found(scope, ids);
	if (!hit.length) return [];
	await prisma.alertEvent.updateMany({
		where: { id: { in: hit }, organisationId: scope.organisationId },
		data: until
			? { snoozedUntil: until, snoozedByUserId: scope.userId, snoozedByEmail: scope.email || null }
			: { snoozedUntil: null, snoozedByUserId: null, snoozedByEmail: null },
	});
	return hit;
}

// ------------------------------------------------------------ one alert

async function one(scope: AlertScope, rawId: unknown, work: (ids: string[]) => Promise<string[]>): Promise<AlertView> {
	if (typeof rawId !== "string" || !ID.test(rawId)) throw new AlertError(getMessage().ALERT_NOT_FOUND, 404);
	const hit = await work([rawId]);
	if (!hit.length) throw new AlertError(getMessage().ALERT_NOT_FOUND, 404);
	return (await views(scope, hit))[0];
}

export function acknowledgeOne(scope: AlertScope, id: unknown, body: unknown, now = new Date()) {
	const [err, options] = parseAckOptions(body, now);
	if (err || !options) throw new AlertError(err || getMessage().ALERT_INVALID_BODY, 400);
	return one(scope, id, (ids) => acknowledgeAlerts(scope, ids, options, now));
}

export function unacknowledgeOne(scope: AlertScope, id: unknown) {
	return one(scope, id, (ids) => unacknowledgeAlerts(scope, ids));
}

export function snoozeOne(scope: AlertScope, id: unknown, body: unknown, now = new Date()) {
	const [err, until] = parseSnooze(body, now);
	if (err || !until) throw new AlertError(err || getMessage().ALERT_INVALID_BODY, 400);
	return one(scope, id, (ids) => snoozeAlerts(scope, ids, until));
}

export function unsnoozeOne(scope: AlertScope, id: unknown) {
	return one(scope, id, (ids) => snoozeAlerts(scope, ids, null));
}

// ----------------------------------------------------------------- bulk

export const BULK_ACTIONS = ["acknowledge", "unacknowledge", "snooze", "unsnooze"] as const;
export type BulkAction = (typeof BULK_ACTIONS)[number];

export async function bulkAlerts(scope: AlertScope, body: unknown, now = new Date()): Promise<{ items: AlertView[]; missing: number }> {
	const m = getMessage();
	if (!body || typeof body !== "object" || Array.isArray(body)) throw new AlertError(m.ALERT_INVALID_BODY, 400);
	const raw = body as Record<string, unknown>;
	if (!(BULK_ACTIONS as readonly unknown[]).includes(raw.action)) throw new AlertError(m.ALERT_BULK_INVALID_ACTION, 400);
	const ids = requireIds(raw.ids);
	let hit: string[];
	switch (raw.action as BulkAction) {
		case "acknowledge": {
			const [err, options] = parseAckOptions(raw, now);
			if (err || !options) throw new AlertError(err || m.ALERT_INVALID_BODY, 400);
			hit = await acknowledgeAlerts(scope, ids, options, now);
			break;
		}
		case "unacknowledge":
			hit = await unacknowledgeAlerts(scope, ids);
			break;
		case "snooze": {
			const [err, until] = parseSnooze(raw, now);
			if (err || !until) throw new AlertError(err || m.ALERT_INVALID_BODY, 400);
			hit = await snoozeAlerts(scope, ids, until);
			break;
		}
		case "unsnooze":
			hit = await snoozeAlerts(scope, ids, null);
			break;
	}
	return { items: hit.length ? await views(scope, hit) : [], missing: ids.length - hit.length };
}
