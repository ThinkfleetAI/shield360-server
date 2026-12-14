import prisma from "@/lib/prisma";
import { queueNotification, type AlertRow, type Route } from "@/lib/alerts/store";
import { isSnoozed } from "@/lib/alerts/holds";
import { consoleLog } from "@/utils/log";

// SHIELD: escalation and lapsing acknowledgements, run by the evaluate job.
//
// A rule may name an escalation step: when one of its alerts is still firing
// and unacknowledged `escalateAfterMinutes` after it fired, it is also sent
// to the rule's escalation channels, and again every `escalationRepeatMinutes`
// (when set) while it stays so. A snoozed alert waits; a maintenance window or
// flapping rule holds the notification back (store.queueNotification) and the
// escalation is tried again on the next run. Resolves are never throttled:
// channels told of an escalation are told when the alert resolves.
//
// Metric rules escalate their own alerts. Event rules escalate the alerts they
// routed, found from the notifications they queued. Alerts that fired more
// than ESCALATION_HORIZON_DAYS ago are left alone, so turning escalation on
// does not page about last month's alerts.

export const ESCALATION_HORIZON_DAYS = 7;
const MAX_ALERTS_PER_RULE = 100;
const MAX_RULES = 500;

type EscalationRule = {
	escalateAfterMinutes: number | null;
	escalationRepeatMinutes: number | null;
};

type EscalationAlert = {
	status: string;
	firedAt: Date;
	acknowledgedAt: Date | null;
	snoozedUntil?: Date | null;
	escalatedAt?: Date | null;
	lastEscalatedAt?: Date | null;
};

/** Whether the alert is due an escalation notification at `now`. Pure. */
export function escalationDue(rule: EscalationRule, alert: EscalationAlert, now: Date): boolean {
	if (!rule.escalateAfterMinutes || alert.status !== "firing" || alert.acknowledgedAt || isSnoozed(alert, now)) return false;
	if (now.getTime() - alert.firedAt.getTime() < rule.escalateAfterMinutes * 60_000) return false;
	if (!alert.escalatedAt) return true;
	if (!rule.escalationRepeatMinutes) return false;
	const last = alert.lastEscalatedAt || alert.escalatedAt;
	return now.getTime() - last.getTime() >= rule.escalationRepeatMinutes * 60_000;
}

export type EscalationSummary = { rules: number; escalated: number };

export async function runEscalations({ now = new Date() }: { now?: Date } = {}): Promise<EscalationSummary> {
	const summary: EscalationSummary = { rules: 0, escalated: 0 };
	const rules = await prisma.alertRule.findMany({
		where: { enabled: true, escalateAfterMinutes: { not: null } },
		take: MAX_RULES,
	});
	const horizon = new Date(now.getTime() - ESCALATION_HORIZON_DAYS * 86_400_000);
	for (const rule of rules) {
		if (!rule.escalateAfterMinutes || !rule.escalationChannelIds?.length) continue;
		summary.rules += 1;
		try {
			const base = {
				organisationId: rule.organisationId,
				status: "firing",
				acknowledgedAt: null,
				firedAt: { gte: horizon, lte: new Date(now.getTime() - rule.escalateAfterMinutes * 60_000) },
			};
			let alerts: AlertRow[];
			if (rule.type === "event") {
				const routed = await prisma.alertDelivery.findMany({
					where: { organisationId: rule.organisationId, ruleId: rule.id, action: "fire", createdAt: { gte: horizon } },
					select: { alertEventId: true },
					take: MAX_ALERTS_PER_RULE * 5,
				});
				const ids = Array.from(new Set(routed.map((d) => d.alertEventId)));
				alerts = ids.length ? await prisma.alertEvent.findMany({ where: { ...base, id: { in: ids } }, take: MAX_ALERTS_PER_RULE }) : [];
			} else {
				alerts = await prisma.alertEvent.findMany({ where: { ...base, ruleId: rule.id }, take: MAX_ALERTS_PER_RULE });
			}
			const route: Route = {
				ruleId: rule.id,
				channelIds: rule.escalationChannelIds,
				quietHours: rule.quietHours,
				projectId: rule.projectId,
				flapping: rule.flapping,
			};
			for (const alert of alerts) {
				if (!escalationDue(rule, alert, now)) continue;
				const queued = await queueNotification(alert, [route], "escalate", now);
				if (!queued) continue;
				await prisma.alertEvent.update({
					where: { id: alert.id },
					data: { escalatedAt: alert.escalatedAt ?? now, lastEscalatedAt: now },
				});
				summary.escalated += 1;
			}
		} catch (err) {
			consoleLog(`Alert escalation for rule ${rule.id} failed: ${err instanceof Error ? err.message.slice(0, 300) : "error"}`);
		}
	}
	return summary;
}

/** Clears acknowledgements whose expiry has passed, so the alerts count as open again. */
export async function expireAcknowledgements({ now = new Date() }: { now?: Date } = {}): Promise<number> {
	const { count } = await prisma.alertEvent.updateMany({
		where: { acknowledgedUntil: { lte: now }, acknowledgedAt: { not: null } },
		data: { acknowledgedAt: null, acknowledgedByUserId: null, acknowledgedByEmail: null, acknowledgedUntil: null, acknowledgedSticky: false },
	});
	return count;
}
