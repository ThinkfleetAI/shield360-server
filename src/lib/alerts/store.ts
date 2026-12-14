import prisma from "@/lib/prisma";
import { isAlertSeverity, severityAtLeast, type AlertSeverity } from "@/lib/alerts/kinds";
import { quietUntil, type QuietHours, parseQuietHours } from "@/lib/alerts/quiet-hours";
// SHIELD: alert silences — maintenance windows, snoozes and flapping hold notifications back.
import { applyHolds } from "@/lib/alerts/holds";
// SHIELD: the AI analyst investigates new alerts; queued without waiting.
import { queueAlertInvestigation } from "@/lib/platform/analyst/investigation/hook";
// SHIELD: immediate delivery — what is queued is sent now, out of band; the job retries.
import { deliverSoon } from "@/lib/alerts/deliver-now";
// SHIELD: incidents — alerts open, join and resolve incidents (never throws).
import { incidentsOnAlertRaised, incidentsOnAlertResolved } from "@/lib/incidents/hook";
// SHIELD: automation workflows — raised, worse and resolved alerts queue matching workflow runs (never throws).
import { workflowsOnAlert } from "@/lib/automation/hook";

// Recording alerts and queueing their notifications.
//
// An alert is one row in alert_events. While it is open to repeats it carries
// its dedupe key in `openKey`, which is unique per organisation: two writers
// racing to raise the same alert make one row, and the loser counts itself as
// a repeat of it. Closing an alert (resolving it, or letting its dedupe window
// pass) clears `openKey`, so the next occurrence starts a new alert.
//
// Notifications are rows in alert_deliveries, unique per alert, channel,
// action and notification number, so queueing the same notification twice is
// a no-op. The delivery job (lib/alerts/delivery.ts) sends them. SHIELD: they
// are also sent at once, out of band (lib/alerts/deliver-now.ts), through the
// same claim, so the job's minute tick is the retry path rather than the wait.

export type AlertRow = NonNullable<Awaited<ReturnType<typeof prisma.alertEvent.findFirst>>>;

export type RaiseInput = {
	organisationId: string;
	projectId?: string | null;
	databaseConfigId?: string | null;
	ruleId?: string | null;
	kind: string;
	severity: AlertSeverity;
	title: string;
	body?: string | null;
	link?: string | null;
	dedupeKey: string;
	attributes?: Record<string, string | number | boolean>;
	value?: number | null;
	occurredAt: Date;
	/**
	 * Repeats within this many minutes of the last one are counted on the open
	 * alert. Null keeps the alert open until it is resolved (metric rules).
	 */
	windowMinutes: number | null;
};

const isUniqueViolation = (err: unknown) => (err as { code?: string })?.code === "P2002";

async function openAlert(organisationId: string, dedupeKey: string) {
	return prisma.alertEvent.findUnique({ where: { organisationId_openKey: { organisationId, openKey: dedupeKey } } });
}

/**
 * SHIELD: whether a repeat at `severity` raises the alert's severity. It never
 * falls: an alert keeps the worst severity it reached.
 */
export function escalates(current: string, next: AlertSeverity): boolean {
	return isAlertSeverity(current) ? current !== next && severityAtLeast(next, current) : true;
}

async function countRepeat(alert: AlertRow, input: RaiseInput): Promise<{ alert: AlertRow; escalated: boolean }> {
	const lastSeenAt = input.occurredAt > alert.lastSeenAt ? input.occurredAt : alert.lastSeenAt;
	// SHIELD: a rise in severity is news. A non-sticky acknowledgement (the
	// default) was for the lesser problem, so it is cleared (Checkmk's sticky
	// and non-sticky acknowledgements).
	const escalated = alert.status === "firing" && escalates(alert.severity, input.severity);
	const clearAck = escalated && !!alert.acknowledgedAt && !alert.acknowledgedSticky;
	const updated = await prisma.alertEvent.update({
		where: { id: alert.id },
		data: {
			occurrences: { increment: 1 },
			lastSeenAt,
			// The newest reading is the one worth showing.
			title: input.title,
			body: input.body ?? alert.body,
			value: input.value ?? alert.value,
			attributes: (input.attributes ?? alert.attributes ?? {}) as object,
			...(escalated ? { severity: input.severity } : {}),
			...(clearAck ? { acknowledgedAt: null, acknowledgedByUserId: null, acknowledgedByEmail: null, acknowledgedUntil: null } : {}),
		},
	});
	return { alert: updated, escalated };
}

/**
 * Records an occurrence. Returns the alert, whether it is new, and (SHIELD)
 * whether a repeat raised its severity — a new alert is notified, and so is an
 * escalated one; any other repeat is counted on the alert it repeats.
 */
export async function raiseAlert(input: RaiseInput): Promise<{ alert: AlertRow; created: boolean; escalated: boolean }> {
	const result = await raiseAlertRow(input);
	// SHIELD: incidents — a new alert may open or join one; a rise in severity raises the incident's.
	if (result.created || result.escalated) await incidentsOnAlertRaised(result.alert, result.created, result.escalated);
	if (result.created || result.escalated) await workflowsOnAlert(result.alert, result.created ? "opened" : "escalated");
	// SHIELD: SOAR playbooks — a new security alert (a detection, a threat-intel match) may start one.
	if (result.created) await import("@/lib/security/playbooks/hook").then(({ playbooksOnAlert }) => playbooksOnAlert(result.alert)).catch(() => undefined);
	return result;
}

async function raiseAlertRow(input: RaiseInput): Promise<{ alert: AlertRow; created: boolean; escalated: boolean }> {
	const existing = await openAlert(input.organisationId, input.dedupeKey);
	if (existing) {
		const windowStart =
			input.windowMinutes === null ? null : new Date(input.occurredAt.getTime() - input.windowMinutes * 60_000);
		if (windowStart === null || existing.lastSeenAt >= windowStart) {
			return { ...(await countRepeat(existing, input)), created: false };
		}
		// Outside the window: this is a new occurrence, not a repeat.
		await prisma.alertEvent.updateMany({
			where: { id: existing.id, openKey: input.dedupeKey },
			data: { openKey: null },
		});
	}
	try {
		const alert = await prisma.alertEvent.create({
			data: {
				organisationId: input.organisationId,
				projectId: input.projectId || null,
				databaseConfigId: input.databaseConfigId || null,
				ruleId: input.ruleId || null,
				kind: input.kind,
				severity: input.severity,
				title: input.title,
				body: input.body || null,
				link: input.link || null,
				dedupeKey: input.dedupeKey,
				openKey: input.dedupeKey,
				attributes: (input.attributes || {}) as object,
				value: input.value ?? null,
				firedAt: input.occurredAt,
				lastSeenAt: input.occurredAt,
			},
		});
		// SHIELD: hand the new alert to the AI analyst. Not awaited, never
		// throws: notifications are queued without waiting for it.
		queueAlertInvestigation(alert);
		return { alert, created: true, escalated: false };
	} catch (err) {
		if (!isUniqueViolation(err)) throw err;
		// Another writer raised it first; this occurrence is a repeat of theirs.
		const raced = await openAlert(input.organisationId, input.dedupeKey);
		if (!raced) throw err;
		return { ...(await countRepeat(raced, input)), created: false };
	}
}

/** Marks an alert resolved and closes it to repeats. */
export async function resolveAlert(alertId: string, at: Date): Promise<AlertRow | null> {
	const { count } = await prisma.alertEvent.updateMany({
		where: { id: alertId, status: "firing" },
		data: { status: "resolved", resolvedAt: at, openKey: null },
	});
	if (!count) return null;
	const resolved = await prisma.alertEvent.findUnique({ where: { id: alertId } });
	// SHIELD: incidents — an incident whose alerts have all resolved may resolve too.
	if (resolved) await incidentsOnAlertResolved(resolved, at);
	if (resolved) await workflowsOnAlert(resolved, "resolved");
	return resolved;
}

/**
 * Who a notification goes to, and when it may be sent. SHIELD: the rule's
 * project (whose maintenance windows apply; the alert's own when absent) and
 * whether the rule is flapping.
 */
export type Route = { ruleId?: string | null; channelIds: string[]; quietHours?: unknown; projectId?: string | null; flapping?: boolean };

/** SHIELD: "escalate" is a fire notification to a rule's escalation channels. */
export type NotifyAction = "fire" | "resolve" | "escalate";

/**
 * Queues one notification of an alert to every channel the routes name.
 *
 * Channels are looked up in the alert's own organisation, so a rule naming
 * another organisation's channel reaches nothing. A critical alert is sent at
 * once; anything else waits out the route's quiet hours.
 *
 * SHIELD: a fire or escalation is not sent through a route held back by a
 * maintenance window, a snooze or a flapping rule (lib/alerts/holds.ts). A
 * resolve is never held: channels told an alert fired are told it is over.
 */
export async function queueNotification(alert: AlertRow, allRoutes: Route[], action: NotifyAction, now: Date): Promise<number> {
	const routes = action === "resolve" ? allRoutes : await applyHolds(alert, allRoutes, now);
	const wanted = Array.from(new Set(routes.flatMap((r) => r.channelIds))).filter(Boolean);
	if (!wanted.length) return 0;
	const channels = await prisma.alertChannel.findMany({
		where: { id: { in: wanted }, organisationId: alert.organisationId, enabled: true },
		select: { id: true },
	});
	if (!channels.length) return 0;

	// When each channel may be sent to: the earliest any route allows.
	const due = new Map<string, { at: Date; ruleId: string | null }>();
	for (const route of routes) {
		const quiet: QuietHours | null = alert.severity === "critical" ? null : parseQuietHours(route.quietHours);
		const at = quiet ? quietUntil(quiet, now) || now : now;
		for (const id of route.channelIds) {
			const current = due.get(id);
			if (!current || at < current.at) due.set(id, { at, ruleId: route.ruleId || null });
		}
	}

	let sequence = 1;
	if (action === "fire" || action === "escalate") {
		const bumped = await prisma.alertEvent.update({
			where: { id: alert.id },
			data: { notifications: { increment: 1 } },
			select: { notifications: true },
		});
		sequence = bumped.notifications;
	}

	const { count } = await prisma.alertDelivery.createMany({
		data: channels.map(({ id }) => ({
			organisationId: alert.organisationId,
			alertEventId: alert.id,
			channelId: id,
			ruleId: due.get(id)?.ruleId ?? null,
			action,
			sequence,
			nextAttemptAt: due.get(id)?.at ?? now,
		})),
		skipDuplicates: true,
	});
	// SHIELD: immediate delivery. Not awaited; the delivery job is the retry path.
	if (count) deliverSoon(alert.id);
	return count;
}
