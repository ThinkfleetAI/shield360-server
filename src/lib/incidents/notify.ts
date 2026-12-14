import prisma from "@/lib/prisma";
import { deliverSoon } from "@/lib/alerts/deliver-now";
import { onCallAt } from "@/lib/incidents/schedule";
import { readLevels } from "@/lib/incidents/policy";
import { createActionLink, type IncidentAction } from "@/lib/incidents/links";
import type { AlertMessage, AlertMessageAction, IncidentMessagePart } from "@/lib/alerts/channels/format";
import { pageSoon } from "@/lib/incidents/pages";

// SHIELD: incidents — paging. One "round" of notifications about an incident:
//
//   trigger      the targets of one escalation level: alert channels (queued
//                in alert_deliveries, sent by the alert delivery job and at
//                once), members, and whoever an on-call schedule has on call
//                (queued in incident_pages, sent by email).
//   acknowledge  everyone paged so far, so they know someone is on it.
//   resolve      everyone paged so far.
//
// Channels and members are looked up in the incident's own organisation, and
// schedules in its project, so a policy naming anything from elsewhere pages
// nobody. Each round has its own sequence number; queueing the same round
// twice is a no-op (both queues are unique per round and recipient).

export type IncidentRow = NonNullable<Awaited<ReturnType<typeof prisma.incident.findFirst>>>;
export type RoundAction = "trigger" | "acknowledge" | "resolve";

const DELIVERY_ACTION: Record<RoundAction, AlertMessageAction> = {
	trigger: "incident_trigger",
	acknowledge: "incident_acknowledge",
	resolve: "incident_resolve",
};

export const isIncidentDeliveryAction = (action: string) => action === "incident_trigger" || action === "incident_acknowledge" || action === "incident_resolve";

/** Members of the organisation among `userIds`. */
async function membersAmong(organisationId: string, userIds: string[]): Promise<string[]> {
	if (!userIds.length) return [];
	const rows = await prisma.organisationUser.findMany({ where: { organisationId, userId: { in: userIds } }, select: { userId: true } });
	return rows.map((r) => r.userId);
}

/** Who one escalation level pages now: channel ids and member user ids. */
export async function levelRecipients(incident: Pick<IncidentRow, "organisationId" | "projectId" | "policyId">, level: number, now: Date) {
	if (!incident.policyId) return { channelIds: [] as string[], userIds: [] as string[] };
	const policy = await prisma.escalationPolicy.findFirst({
		where: { id: incident.policyId, organisationId: incident.organisationId, projectId: incident.projectId },
		select: { levels: true },
	});
	const targets = readLevels(policy?.levels)[level]?.targets ?? [];
	const channelIds = targets.filter((t) => t.type === "channel").map((t) => t.id);
	const userIds = targets.filter((t) => t.type === "user").map((t) => t.id);
	const scheduleIds = targets.filter((t) => t.type === "schedule").map((t) => t.id);
	if (scheduleIds.length) {
		const schedules = await prisma.onCallSchedule.findMany({
			where: { id: { in: scheduleIds }, organisationId: incident.organisationId, projectId: incident.projectId },
			include: { overrides: { where: { endsAt: { gt: now } } } },
		});
		for (const schedule of schedules) {
			const who = onCallAt(schedule, schedule.overrides, now);
			if (who) userIds.push(who.userId);
		}
	}
	const channels = channelIds.length
		? await prisma.alertChannel.findMany({ where: { id: { in: channelIds }, organisationId: incident.organisationId, enabled: true }, select: { id: true } })
		: [];
	return { channelIds: channels.map((c) => c.id), userIds: await membersAmong(incident.organisationId, Array.from(new Set(userIds))) };
}

/** Everyone paged about the incident so far. */
async function pagedSoFar(incident: Pick<IncidentRow, "id" | "organisationId">) {
	const [deliveries, pages] = await Promise.all([
		prisma.alertDelivery.findMany({ where: { organisationId: incident.organisationId, incidentId: incident.id, action: "incident_trigger" }, select: { channelId: true }, distinct: ["channelId"] }),
		prisma.incidentPage.findMany({ where: { incidentId: incident.id, action: "trigger" }, select: { userId: true }, distinct: ["userId"] }),
	]);
	const channels = deliveries.length
		? await prisma.alertChannel.findMany({ where: { id: { in: deliveries.map((d) => d.channelId) }, organisationId: incident.organisationId, enabled: true }, select: { id: true } })
		: [];
	return { channelIds: channels.map((c) => c.id), userIds: await membersAmong(incident.organisationId, pages.map((p) => p.userId)) };
}

export type RoundSummary = { channels: number; people: number };

/**
 * Queues one round of notifications and sends it at once (the delivery jobs
 * retry). `level` is the escalation level a trigger pages.
 */
export async function notifyRound(incident: IncidentRow, action: RoundAction, level: number, now: Date): Promise<RoundSummary> {
	const { channelIds, userIds } = action === "trigger" ? await levelRecipients(incident, level, now) : await pagedSoFar(incident);
	if (!channelIds.length && !userIds.length) return { channels: 0, people: 0 };
	const bumped = await prisma.incident.update({ where: { id: incident.id }, data: { notifications: { increment: 1 } }, select: { notifications: true } });
	const sequence = bumped.notifications;
	let channels = 0;
	if (channelIds.length && incident.firstAlertId) {
		const { count } = await prisma.alertDelivery.createMany({
			data: channelIds.map((channelId) => ({
				organisationId: incident.organisationId,
				alertEventId: incident.firstAlertId!,
				channelId,
				ruleId: null,
				action: DELIVERY_ACTION[action],
				sequence,
				incidentId: incident.id,
				nextAttemptAt: now,
			})),
			skipDuplicates: true,
		});
		channels = count;
		if (count) deliverSoon(incident.firstAlertId);
	}
	let people = 0;
	if (userIds.length) {
		const { count } = await prisma.incidentPage.createMany({
			data: userIds.map((userId) => ({ organisationId: incident.organisationId, incidentId: incident.id, userId, action, level, sequence, nextAttemptAt: now })),
			skipDuplicates: true,
		});
		people = count;
		if (count) pageSoon(incident.id);
	}
	return { channels, people };
}

// ------------------------------------------------------------- messages

/** Types of channel whose message a person reads, so it carries the signed links. */
const LINKED_CHANNELS = new Set(["email", "slack", "teams"]);

/** The links a message about the incident carries, for its recipient. */
async function linksFor(incident: Pick<IncidentRow, "id" | "organisationId" | "status">, action: AlertMessageAction, recipient: { type: "user" | "channel"; id: string }, now: Date) {
	const wanted: IncidentAction[] =
		incident.status === "resolved" || action === "incident_resolve" ? [] : action === "incident_acknowledge" || incident.status === "acknowledged" ? ["resolve"] : ["acknowledge", "resolve"];
	const out: { acknowledgeUrl?: string | null; resolveUrl?: string | null } = {};
	for (const which of wanted) {
		const url = await createActionLink(incident, which, recipient, now);
		if (which === "acknowledge") out.acknowledgeUrl = url;
		else out.resolveUrl = url;
	}
	return out;
}

/**
 * An incident notification built on the message of the alert it is queued
 * against: the incident's title and severity, its state, and (for people
 * reading it) signed acknowledge and resolve links. Null when it should no
 * longer be sent: a trigger for an incident someone already acknowledged or
 * resolved.
 */
export async function incidentMessage(
	base: AlertMessage,
	incidentId: string,
	organisationId: string,
	recipient: { type: "user" | "channel"; id: string; channelType?: string },
	now: Date
): Promise<AlertMessage | null> {
	const incident = await prisma.incident.findFirst({ where: { id: incidentId, organisationId } });
	if (!incident) return null;
	if (base.action === "incident_trigger" && incident.status !== "triggered") return null;
	const links = recipient.type === "user" || LINKED_CHANNELS.has(recipient.channelType || "") ? await linksFor(incident, base.action, recipient, now) : {};
	const part: IncidentMessagePart = {
		id: incident.id,
		status: incident.status === "acknowledged" || incident.status === "resolved" ? incident.status : "triggered",
		service: incident.service || null,
		alertCount: incident.alertCount,
		level: incident.escalationLevel,
		actorEmail: base.action === "incident_acknowledge" ? incident.acknowledgedByEmail : base.action === "incident_resolve" ? incident.resolvedByEmail : null,
		...links,
	};
	return {
		...base,
		title: incident.title,
		severity: incident.severity === "critical" || incident.severity === "warning" || incident.severity === "info" ? incident.severity : base.severity,
		status: incident.status === "resolved" ? "resolved" : "firing",
		resolvedAt: incident.resolvedAt ? incident.resolvedAt.toISOString() : null,
		url: base.url ? incidentUrl(base.url, incident.id) : null,
		incident: part,
	};
}

/** The incident's page in Shield360, on the same deployment as `alertUrl`. */
function incidentUrl(alertUrl: string, incidentId: string): string {
	try {
		const url = new URL(alertUrl);
		return `${url.origin}/alerts/incidents?incident=${encodeURIComponent(incidentId)}`;
	} catch {
		return alertUrl;
	}
}
