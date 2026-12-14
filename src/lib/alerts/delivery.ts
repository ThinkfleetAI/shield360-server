import prisma from "@/lib/prisma";
// SHIELD: attributes that name someone never leave the platform.
import { outboundAttributes } from "@/lib/alerts/outbound";
import getMessage from "@/constants/messages";
import { isAlertSeverity } from "@/lib/alerts/kinds";
import { absoluteLink, appBaseUrl, type AlertMessage, type AlertMessageAction } from "@/lib/alerts/channels/format";
import { sendToChannel, type SendDeps, type SendResult } from "@/lib/alerts/channels/send";
import { consoleLog } from "@/utils/log";
// SHIELD: demo — nothing is sent for the demo organisation.
import { isDemoOrganisationId } from "@/lib/demo/config";
// SHIELD: alert silences — a maintenance window or snooze that began while a notification waited.
import { deliveryHoldChecker } from "@/lib/alerts/holds";

// The delivery job: sends queued notifications, retrying with backoff.
//
// A delivery is claimed by setting a short lease (lockedUntil) on it, only if
// it is still pending and unleased — so two workers never send the same one.
// A failure that retrying could fix (a timeout, a 5xx, a 429) is tried again
// after 30s, 1m, 2m, 4m… up to an hour between tries, and given up after
// MAX_ATTEMPTS. A failure retrying cannot fix (an address safe-fetch refuses,
// a 4xx, email not set up) ends the delivery at once.

export const MAX_ATTEMPTS = 8;
/** SHIELD: incidents — deliveries that are about an incident rather than an alert. */
const INCIDENT_ACTIONS = new Set(["incident_trigger", "incident_acknowledge", "incident_resolve"]);
const BASE_DELAY_MS = 30_000;
const MAX_DELAY_MS = 3_600_000;
const LEASE_MS = 120_000;

/** The wait before retry number `attempt` (1-based), with up to 10% jitter. */
export function backoffDelay(attempt: number, random: () => number = Math.random): number {
	const base = Math.min(BASE_DELAY_MS * 2 ** Math.max(0, attempt - 1), MAX_DELAY_MS);
	return Math.round(base * (1 + 0.1 * random()));
}

type AlertForMessage = {
	id: string;
	kind: string;
	severity: string;
	status: string;
	title: string;
	body: string | null;
	link: string | null;
	firedAt: Date;
	resolvedAt: Date | null;
	occurrences: number;
	value: number | null;
	projectId: string | null;
	attributes: unknown;
	/** SHIELD: the AI analyst's finding, for the "investigation ready" follow-up's link. */
	analystFindingId?: string | null;
};

export function buildMessage(
	alert: AlertForMessage,
	action: AlertMessageAction,
	deliveryId: string,
	projectName: string | null,
	base: string | null = appBaseUrl()
): AlertMessage {
	// SHIELD: the AI analyst's follow-up says only that an investigation is
	// ready, with a link to it: no title, body or attributes, which could carry
	// what the investigation is about.
	if (action === "investigation") {
		const link = alert.analystFindingId ? `/analyst/findings?finding=${encodeURIComponent(alert.analystFindingId)}` : `/alerts?status=all#${alert.id}`;
		return {
			deliveryId,
			alertId: alert.id,
			kind: alert.kind,
			severity: isAlertSeverity(alert.severity) ? alert.severity : "warning",
			status: alert.status === "resolved" ? "resolved" : "firing",
			action,
			title: getMessage().ALERT_NOTIFY_INVESTIGATION_READY,
			body: null,
			url: absoluteLink(link, base),
			firedAt: alert.firedAt.toISOString(),
			resolvedAt: alert.resolvedAt ? alert.resolvedAt.toISOString() : null,
			occurrences: alert.occurrences,
			value: null,
			projectId: alert.projectId,
			projectName,
			attributes: {},
		};
	}
	return {
		deliveryId,
		alertId: alert.id,
		kind: alert.kind,
		severity: isAlertSeverity(alert.severity) ? alert.severity : "warning",
		status: action === "resolve" || alert.status === "resolved" ? "resolved" : "firing",
		action,
		title: alert.title,
		body: alert.body,
		url: absoluteLink(alert.link, base),
		firedAt: alert.firedAt.toISOString(),
		resolvedAt: alert.resolvedAt ? alert.resolvedAt.toISOString() : null,
		occurrences: alert.occurrences,
		value: alert.value,
		projectId: alert.projectId,
		projectName,
		// SHIELD: nothing that names who or what an alert is about leaves the platform.
		attributes: outboundAttributes(alert.attributes),
	};
}

export type DeliverySummary = { claimed: number; sent: number; retried: number; failed: number; skipped: number };

export async function processDeliveries(
	{ now = new Date(), limit = 50, send = sendToChannel, deps = {}, random = Math.random, alertEventIds }: {
		now?: Date;
		limit?: number;
		/**
		 * SHIELD: immediate delivery (lib/alerts/deliver-now.ts) — only these
		 * alerts' notifications. Claimed exactly as the job claims them, so the
		 * job and an immediate send never both send one.
		 */
		alertEventIds?: string[];
		send?: (channel: Parameters<typeof sendToChannel>[0], message: AlertMessage, deps?: SendDeps) => Promise<SendResult>;
		deps?: SendDeps;
		random?: () => number;
	} = {}
): Promise<DeliverySummary> {
	const summary: DeliverySummary = { claimed: 0, sent: 0, retried: 0, failed: 0, skipped: 0 };
	const unleased = { OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }] };
	const due = await prisma.alertDelivery.findMany({
		where: { status: "pending", nextAttemptAt: { lte: now }, ...unleased, ...(alertEventIds ? { alertEventId: { in: alertEventIds } } : {}) },
		orderBy: { nextAttemptAt: "asc" },
		take: limit,
		include: { channel: true, alertEvent: true },
	});
	const projectNames = new Map<string, string | null>();
	const projectName = async (id: string | null) => {
		if (!id) return null;
		if (!projectNames.has(id)) {
			const project = await prisma.project.findUnique({ where: { id }, select: { name: true } }).catch(() => null);
			projectNames.set(id, project?.name ?? null);
		}
		return projectNames.get(id) ?? null;
	};
	const holdOf = deliveryHoldChecker();

	for (const delivery of due) {
		const { count } = await prisma.alertDelivery.updateMany({
			where: { id: delivery.id, status: "pending", ...unleased },
			data: { lockedUntil: new Date(now.getTime() + LEASE_MS), attempts: { increment: 1 } },
		});
		if (!count) continue;
		summary.claimed += 1;
		const attempt = delivery.attempts + 1;

		// A channel is only ever sent its own organisation's alerts.
		if (!delivery.channel.enabled || delivery.channel.organisationId !== delivery.alertEvent.organisationId) {
			await prisma.alertDelivery.update({
				where: { id: delivery.id },
				data: { status: "skipped", lockedUntil: null, lastError: getMessage().ALERT_DELIVERY_CHANNEL_DISABLED },
			});
			summary.skipped += 1;
			continue;
		}

		// SHIELD: demo — the demo organisation's channels are seeded for show
		// (addresses on reserved domains); its alerts are never sent anywhere.
		if (isDemoOrganisationId(delivery.alertEvent.organisationId)) {
			await prisma.alertDelivery.update({
				where: { id: delivery.id },
				data: { status: "skipped", lockedUntil: null, lastError: getMessage().ALERT_DELIVERY_DEMO },
			});
			summary.skipped += 1;
			continue;
		}

		// SHIELD: a fire or escalation that came due inside a maintenance window
		// or a snooze (it waited out quiet hours, say) is not sent. Resolves are.
		if (delivery.action === "fire" || delivery.action === "escalate") {
			const hold = await holdOf(delivery.alertEvent, delivery.ruleId, now);
			if (hold) {
				const m = getMessage();
				await prisma.alertDelivery.update({
					where: { id: delivery.id },
					data: { status: "skipped", lockedUntil: null, lastError: hold.reason === "maintenance" ? m.ALERT_DELIVERY_MAINTENANCE : m.ALERT_DELIVERY_SNOOZED },
				});
				summary.skipped += 1;
				continue;
			}
		}

		let result: SendResult;
		try {
			// SHIELD: incidents — an incident notification queued against its first alert.
			const incidentAction = delivery.incidentId && INCIDENT_ACTIONS.has(delivery.action) ? (delivery.action as AlertMessageAction) : null;
			let message: AlertMessage | null = buildMessage(
				delivery.alertEvent,
				// SHIELD: "investigation" is the AI analyst's follow-up.
				incidentAction ?? (delivery.action === "resolve" ? "resolve" : delivery.action === "investigation" ? "investigation" : "fire"),
				delivery.id,
				await projectName(delivery.alertEvent.projectId)
			);
			if (incidentAction && delivery.incidentId) {
				const { incidentMessage } = await import("@/lib/incidents/notify");
				message = await incidentMessage(message, delivery.incidentId, delivery.alertEvent.organisationId, { type: "channel", id: delivery.channel.id, channelType: delivery.channel.type }, now);
				if (!message) {
					await prisma.alertDelivery.update({
						where: { id: delivery.id },
						data: { status: "skipped", lockedUntil: null, lastError: getMessage().INCIDENT_PAGE_NO_LONGER_NEEDED },
					});
					summary.skipped += 1;
					continue;
				}
			}
			result = await send(delivery.channel, message, deps);
		} catch (err) {
			consoleLog(`Alert delivery ${delivery.id} failed unexpectedly: ${err instanceof Error ? err.name : "error"}`);
			result = { ok: false, error: getMessage().ALERT_DELIVERY_UNREACHABLE };
		}

		if (result.ok) {
			await prisma.alertDelivery.update({
				where: { id: delivery.id },
				data: { status: "sent", sentAt: now, lockedUntil: null, lastError: null, responseStatus: result.status ?? null },
			});
			summary.sent += 1;
		} else if (result.skipped) {
			await prisma.alertDelivery.update({
				where: { id: delivery.id },
				data: { status: "skipped", lockedUntil: null, lastError: result.error ?? null },
			});
			summary.skipped += 1;
		} else if (result.permanent || attempt >= MAX_ATTEMPTS) {
			await prisma.alertDelivery.update({
				where: { id: delivery.id },
				data: { status: "failed", lockedUntil: null, lastError: result.error ?? null, responseStatus: result.status ?? null },
			});
			summary.failed += 1;
		} else {
			await prisma.alertDelivery.update({
				where: { id: delivery.id },
				data: {
					status: "pending",
					lockedUntil: null,
					nextAttemptAt: new Date(now.getTime() + backoffDelay(attempt, random)),
					lastError: result.error ?? null,
					responseStatus: result.status ?? null,
				},
			});
			summary.retried += 1;
		}
	}
	return summary;
}
