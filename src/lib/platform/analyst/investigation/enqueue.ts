import prisma from "@/lib/prisma";
import { dedupeWindowMinutesOf, isAlertSeverity, severityAtLeast } from "@/lib/alerts/kinds";
import { getAnalystSettings } from "../settings";

// Which raised alerts the analyst investigates on its own.
//
// Called once per new alert, after it is recorded (lib/alerts/store.ts) and
// never awaited by the alert's own path, so delivery neither waits on it nor
// fails with it. An alert is queued when:
//
//   - the analyst is on for its organisation, and
//   - its severity is at least the organisation's floor (warning unless
//     changed), or whoever raised it asked: attributes.investigate === true
//
// and then, in this order, it may still be recorded as skipped:
//
//   duplicate   an investigation of the same dedupe key was queued within the
//               kind's dedupe window (an hour unless the kind says otherwise)
//   storm_cap   the organisation already queued its hourly run cap of
//               automatic investigations in the last hour, so a storm of
//               alerts cannot start hundreds of runs
//
// An alert below the floor, or raised while the analyst is off, gets no row:
// the alert screen offers "Investigate now" for it instead.
//
// SHIELD: AI analyst on demand — and unless the organisation turned automatic
// runs on (autoRun), only an alert whose rule asked is queued; every other one
// waits for "Investigate now".

const HOUR_MS = 3_600_000;
const ACTIVE = ["pending", "running", "done"];

export type EnqueueOutcome = "queued" | "duplicate" | "storm_cap" | "below_floor" | "disabled" | "on_demand" | "exists";

export type AlertForQueue = {
	id: string;
	organisationId: string;
	kind: string;
	severity: string;
	dedupeKey: string;
	attributes: unknown;
};

const isUniqueViolation = (err: unknown) => (err as { code?: string })?.code === "P2002";

/** Whether an alert asks to be investigated whatever its severity. */
export const asksForInvestigation = (attributes: unknown) =>
	!!attributes && typeof attributes === "object" && (attributes as Record<string, unknown>).investigate === true;

export async function enqueueAlertInvestigation(alert: AlertForQueue, now = new Date()): Promise<EnqueueOutcome> {
	// The analyst's own announcements (its weekly briefing) are not alerts to investigate.
	if (alert.kind.startsWith("analyst.")) return "below_floor";
	const settings = await getAnalystSettings(alert.organisationId);
	if (!settings.enabled) return "disabled";
	if (!settings.autoRun && !asksForInvestigation(alert.attributes)) return "on_demand";
	const severity = isAlertSeverity(alert.severity) ? alert.severity : "info";
	if (!severityAtLeast(severity, settings.severityFloor) && !asksForInvestigation(alert.attributes)) return "below_floor";

	let status: "pending" | "skipped" = "pending";
	let reason: "duplicate" | "storm_cap" | null = null;

	const windowStart = new Date(now.getTime() - dedupeWindowMinutesOf(alert.kind) * 60_000);
	const earlier = await prisma.analystInvestigation.findFirst({
		where: { organisationId: alert.organisationId, alertDedupeKey: alert.dedupeKey, queuedAt: { gte: windowStart }, status: { in: ACTIVE } },
		select: { id: true },
	});
	if (earlier) {
		status = "skipped";
		reason = "duplicate";
	} else if (settings.hourlyRunCap !== null) {
		// SHIELD: the storm cap is the organisation's optional hourly cap; with
		// none set, de-duplication and the plan's allowance (or its own key) bound it.
		const lastHour = await prisma.analystInvestigation.count({
			where: { organisationId: alert.organisationId, trigger: "auto", status: { in: ACTIVE }, queuedAt: { gte: new Date(now.getTime() - HOUR_MS) } },
		});
		if (lastHour >= settings.hourlyRunCap) {
			status = "skipped";
			reason = "storm_cap";
		}
	}

	try {
		await prisma.analystInvestigation.create({
			data: {
				organisationId: alert.organisationId,
				alertEventId: alert.id,
				alertDedupeKey: alert.dedupeKey,
				status,
				reason,
				trigger: "auto",
				queuedAt: now,
				...(status === "skipped" ? { finishedAt: now } : {}),
			},
		});
	} catch (err) {
		if (isUniqueViolation(err)) return "exists";
		throw err;
	}
	return reason ?? "queued";
}

export type ManualRequestResult =
	| { ok: true }
	| { ok: false; why: "not_found" | "already_queued" | "already_done" };

/**
 * "Investigate now": queue an alert a person picked, whatever its severity.
 * The caller has already checked the analyst is on, a model is configured and
 * the budget has room; the alert must be in the caller's organisation and
 * project (or organisation-wide), as the alerts inbox shows it.
 */
export async function requestInvestigation(
	scope: { organisationId: string; projectId: string },
	alertId: string,
	userId: string,
	now = new Date()
): Promise<ManualRequestResult> {
	const alert = await prisma.alertEvent.findFirst({
		where: { id: alertId, organisationId: scope.organisationId, OR: [{ projectId: scope.projectId }, { projectId: null }] },
		select: { id: true, organisationId: true, dedupeKey: true },
	});
	if (!alert) return { ok: false, why: "not_found" };
	const existing = await prisma.analystInvestigation.findUnique({ where: { alertEventId: alert.id }, select: { id: true, status: true } });
	if (existing?.status === "pending" || existing?.status === "running") return { ok: false, why: "already_queued" };
	if (existing?.status === "done") return { ok: false, why: "already_done" };
	const fresh = { status: "pending", reason: null, trigger: "manual", requestedByUserId: userId, attempts: 0, lockedUntil: null, queuedAt: now, startedAt: null, finishedAt: null };
	if (existing) {
		await prisma.analystInvestigation.update({ where: { id: existing.id }, data: fresh });
	} else {
		try {
			await prisma.analystInvestigation.create({
				data: { organisationId: alert.organisationId, alertEventId: alert.id, alertDedupeKey: alert.dedupeKey, ...fresh },
			});
		} catch (err) {
			if (isUniqueViolation(err)) return { ok: false, why: "already_queued" };
			throw err;
		}
	}
	return { ok: true };
}
