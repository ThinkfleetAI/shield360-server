import prisma from "@/lib/prisma";

// "Investigation ready": a follow-up to the channels that were told the alert
// fired. Chat and email only — Slack, Teams and email channels — and only that
// an investigation is ready, with a link: the investigation itself, and
// anything it says about people, stays in Shield360 behind its permissions.
// PagerDuty and webhooks are not sent one: a second PagerDuty event would
// re-trigger the incident, and a webhook receiver acts on alerts, not on
// commentary about them.
//
// The follow-up is an ordinary queued delivery (action "investigation"), so
// the delivery job sends and retries it like any other, never before the
// alert's own notification is due.

export const FOLLOW_UP_CHANNEL_TYPES = ["email", "slack", "teams"] as const;

export async function queueInvestigationReady(alert: { id: string; organisationId: string }, now = new Date()): Promise<number> {
	const fired = await prisma.alertDelivery.findMany({
		where: {
			alertEventId: alert.id,
			organisationId: alert.organisationId,
			action: "fire",
			status: { in: ["pending", "sent"] },
			channel: { organisationId: alert.organisationId, enabled: true, type: { in: [...FOLLOW_UP_CHANNEL_TYPES] } },
		},
		select: { channelId: true, ruleId: true, nextAttemptAt: true },
	});
	if (!fired.length) return 0;
	const byChannel = new Map<string, { ruleId: string | null; at: Date }>();
	for (const d of fired) {
		const at = d.nextAttemptAt > now ? d.nextAttemptAt : now;
		const current = byChannel.get(d.channelId);
		if (!current || at > current.at) byChannel.set(d.channelId, { ruleId: d.ruleId, at });
	}
	const { count } = await prisma.alertDelivery.createMany({
		data: Array.from(byChannel.entries()).map(([channelId, { ruleId, at }]) => ({
			organisationId: alert.organisationId,
			alertEventId: alert.id,
			channelId,
			ruleId,
			action: "investigation",
			sequence: 1,
			nextAttemptAt: at,
		})),
		skipDuplicates: true,
	});
	return count;
}
