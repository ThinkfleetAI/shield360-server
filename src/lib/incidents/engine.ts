import prisma from "@/lib/prisma";
import { consoleLog } from "@/utils/log";
import { isAlertSeverity, severityAtLeast } from "@/lib/alerts/kinds";
import { holdOf, loadWindows } from "@/lib/alerts/holds";
import { writeAuditEvent } from "@/lib/audit/record";
import { choosePolicy, escalationDueAt, groupKeyOf, readLevels, serviceOf, stepAfter, withinGroupWindow, type AlertForIncident } from "@/lib/incidents/policy";
import { notifyRound, type IncidentRow, type RoundAction } from "@/lib/incidents/notify";
import { INCIDENT_LIMITS, type IncidentEventType } from "@/lib/incidents/shared";

// SHIELD: incidents — the lifecycle.
//
//   alert raised     The first enabled escalation policy of the alert's
//                    project that matches it (kinds, least severity,
//                    services) decides. An open incident with the same group
//                    key (policy + service, kind, or the alert itself) gains
//                    the alert; otherwise a new incident is triggered and its
//                    policy's first level is paged. An alert raised inside a
//                    maintenance window of its project opens nothing.
//   escalation       While it is triggered (nobody has acknowledged it), each
//                    level's delay after it was paged, the next level is
//                    paged; after the last, the policy starts again up to
//                    `repeat` times (runIncidentEscalations, on the fast
//                    cadence).
//   acknowledged     Escalation stops; everyone paged is told.
//   resolved         By a person, or automatically once every alert in it
//                    has resolved (when the policy says so). Everyone paged is
//                    told; a later alert in the same group opens a new one.
//
// Every state change is written to the incident's timeline and the audit log.
// Two writers racing to open the same incident make one (openKey is unique per
// organisation); every transition is a conditional update, so two people
// acknowledging at once record one acknowledgement.

export type IncidentActor = { type: "user" | "link" | "system"; userId?: string | null; email?: string | null };

const SYSTEM: IncidentActor = { type: "system" };

const isUniqueViolation = (err: unknown) => (err as { code?: string })?.code === "P2002";

const clip = (value: string, max: number) => (value.length > max ? `${value.slice(0, max - 1)}…` : value);

async function timeline(
	incident: { id: string; organisationId: string },
	type: IncidentEventType,
	actor: IncidentActor,
	detail: Record<string, string | number | boolean> = {},
	message: string | null = null
) {
	await prisma.incidentEvent.create({
		data: {
			incidentId: incident.id,
			organisationId: incident.organisationId,
			type,
			actorType: actor.type,
			actorUserId: actor.userId || null,
			actorEmail: actor.email || null,
			message,
			detail,
		},
	});
}

async function audit(incident: { id: string; organisationId: string; projectId: string }, action: string, actor: IncidentActor, metadata: Record<string, unknown> = {}) {
	await writeAuditEvent(
		{ category: "change", action, outcome: "success", targetType: "incident", targetId: incident.id, metadata: { projectId: incident.projectId, via: actor.type, ...metadata } },
		{ actorType: actor.type === "system" ? "system" : "user", actorId: actor.userId || undefined, actorEmail: actor.email || undefined, organisationId: incident.organisationId }
	).catch((err) => consoleLog(`Incident audit failed: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`));
}

async function projectOfAlert(alert: { organisationId: string; projectId: string | null; databaseConfigId?: string | null }): Promise<string | null> {
	if (alert.projectId) return alert.projectId;
	if (!alert.databaseConfigId) return null;
	const config = await prisma.databaseConfig.findUnique({
		where: { id: alert.databaseConfigId },
		select: { projectId: true, project: { select: { organisationId: true } } },
	});
	return config?.project?.organisationId === alert.organisationId ? config.projectId : null;
}

type RaisedAlert = AlertForIncident & {
	organisationId: string;
	projectId: string | null;
	databaseConfigId?: string | null;
	title: string;
	firedAt: Date;
	kind: string;
};

/** Pages level 0 of a new incident and sets when the next level is due. */
async function triggerPaging(incident: IncidentRow, now: Date) {
	const policy = incident.policyId ? await prisma.escalationPolicy.findFirst({ where: { id: incident.policyId, organisationId: incident.organisationId } }) : null;
	const levels = readLevels(policy?.levels);
	const sent = await notifyRound(incident, "trigger", 0, now);
	const dueAt = escalationDueAt(levels, 0, 0, policy?.repeat ?? 0, now);
	if (dueAt) await prisma.incident.update({ where: { id: incident.id }, data: { nextEscalationAt: dueAt } });
	await timeline(incident, "notified", SYSTEM, { level: 1, channels: sent.channels, people: sent.people });
}

/**
 * An alert was raised: open an incident for it, or add it to the open one of
 * its group. Returns the incident's id, or null when no policy wants it.
 */
export async function incidentForAlert(alert: RaisedAlert, now = new Date()): Promise<string | null> {
	const projectId = await projectOfAlert(alert);
	if (!projectId) return null;
	const policies = await prisma.escalationPolicy.findMany({
		where: { organisationId: alert.organisationId, projectId, enabled: true },
		orderBy: { createdAt: "asc" },
		take: INCIDENT_LIMITS.maxPoliciesPerProject,
	});
	const policy = choosePolicy(policies, alert);
	if (!policy) return null;
	// A maintenance window of the project holds incidents back as it holds notifications.
	const windows = await loadWindows(alert.organisationId, [projectId]);
	const hold = holdOf({ ...alert, projectId }, { projectId }, windows, now);
	if (hold?.reason === "maintenance") return null;

	const groupKey = groupKeyOf(policy, alert);
	const severity = isAlertSeverity(alert.severity) ? alert.severity : "warning";
	const existing = await prisma.incident.findUnique({ where: { organisationId_openKey: { organisationId: alert.organisationId, openKey: groupKey } } });
	if (existing) {
		if (withinGroupWindow(existing.lastAlertAt, policy.groupWindowMinutes, now)) return addAlert(existing, alert, now);
		// SHIELD: alert grouping — past the group window: it stops gathering (and stays open for its responders); a new incident starts.
		const { count } = await prisma.incident.updateMany({ where: { id: existing.id, organisationId: alert.organisationId, openKey: groupKey }, data: { openKey: null } });
		if (count) await timeline(existing, "grouping_closed", SYSTEM, { windowMinutes: policy.groupWindowMinutes ?? 0 });
	}

	let incident: IncidentRow;
	try {
		incident = await prisma.incident.create({
			data: {
				organisationId: alert.organisationId,
				projectId,
				policyId: policy.id,
				title: clip(alert.title, 200),
				service: serviceOf(alert),
				severity,
				status: "triggered",
				groupKey,
				openKey: groupKey,
				firstAlertId: alert.id,
				triggeredAt: now,
				lastAlertAt: now,
				alerts: { create: { alertEventId: alert.id, organisationId: alert.organisationId } },
			},
		});
	} catch (err) {
		if (!isUniqueViolation(err)) throw err;
		const raced = await prisma.incident.findUnique({ where: { organisationId_openKey: { organisationId: alert.organisationId, openKey: groupKey } } });
		if (!raced) throw err;
		return addAlert(raced, alert, now);
	}
	await timeline(incident, "triggered", SYSTEM, { alertId: alert.id, kind: alert.kind, severity });
	await audit(incident, "incident.triggered", SYSTEM, { policyId: policy.id, alertId: alert.id });
	await triggerPaging(incident, now);
	return incident.id;
}

async function addAlert(incident: IncidentRow, alert: RaisedAlert, now: Date): Promise<string> {
	const { count } = await prisma.incidentAlert.createMany({
		data: [{ incidentId: incident.id, alertEventId: alert.id, organisationId: incident.organisationId }],
		skipDuplicates: true,
	});
	if (!count) return incident.id;
	const raise = isAlertSeverity(alert.severity) && isAlertSeverity(incident.severity) && alert.severity !== incident.severity && severityAtLeast(alert.severity, incident.severity);
	await prisma.incident.update({
		where: { id: incident.id },
		data: { alertCount: { increment: 1 }, lastAlertAt: now, ...(raise ? { severity: alert.severity } : {}) },
	});
	await timeline(incident, "alert_added", SYSTEM, { alertId: alert.id, kind: alert.kind, severity: alert.severity });
	if (raise) await timeline(incident, "severity_raised", SYSTEM, { from: incident.severity, to: alert.severity });
	return incident.id;
}

/** An alert's severity rose: so does that of the open incidents it is in. */
export async function alertSeverityRaised(alert: { id: string; organisationId: string; severity: string }): Promise<void> {
	if (!isAlertSeverity(alert.severity)) return;
	const links = await prisma.incidentAlert.findMany({ where: { alertEventId: alert.id, organisationId: alert.organisationId }, select: { incidentId: true } });
	for (const { incidentId } of links) {
		const incident = await prisma.incident.findFirst({ where: { id: incidentId, organisationId: alert.organisationId, status: { not: "resolved" } } });
		if (!incident || !isAlertSeverity(incident.severity) || incident.severity === alert.severity || !severityAtLeast(alert.severity, incident.severity)) continue;
		await prisma.incident.update({ where: { id: incident.id }, data: { severity: alert.severity } });
		await timeline(incident, "severity_raised", SYSTEM, { from: incident.severity, to: alert.severity, alertId: alert.id });
	}
}

/** An alert resolved: an incident whose alerts have all resolved resolves too, when its policy says so. */
export async function alertResolved(alert: { id: string; organisationId: string }, now = new Date()): Promise<string[]> {
	const links = await prisma.incidentAlert.findMany({ where: { alertEventId: alert.id, organisationId: alert.organisationId }, select: { incidentId: true } });
	const resolved: string[] = [];
	for (const { incidentId } of links) {
		const incident = await prisma.incident.findFirst({ where: { id: incidentId, organisationId: alert.organisationId, status: { not: "resolved" } }, include: { policy: { select: { autoResolve: true } } } });
		if (!incident) continue;
		if (incident.policy && !incident.policy.autoResolve) continue;
		const members = await prisma.incidentAlert.findMany({ where: { incidentId }, select: { alertEventId: true } });
		const stillFiring = await prisma.alertEvent.count({ where: { id: { in: members.map((m) => m.alertEventId) }, organisationId: alert.organisationId, status: "firing" } });
		if (stillFiring) continue;
		const done = await transition(incident, "resolve", SYSTEM, now, { auto: true });
		if (done) resolved.push(incident.id);
	}
	return resolved;
}

// ------------------------------------------------------------ transitions

/**
 * Acknowledges or resolves an incident. Returns the updated row, or null when
 * it was already in that state (or past it), so a second click changes nothing.
 */
export async function transition(
	incident: IncidentRow,
	to: "acknowledge" | "resolve",
	actor: IncidentActor,
	now = new Date(),
	{ auto = false }: { auto?: boolean } = {}
): Promise<IncidentRow | null> {
	const from = to === "acknowledge" ? ["triggered"] : ["triggered", "acknowledged"];
	const data =
		to === "acknowledge"
			? { status: "acknowledged", acknowledgedAt: now, acknowledgedByUserId: actor.userId || null, acknowledgedByEmail: actor.email || null, nextEscalationAt: null }
			: { status: "resolved", resolvedAt: now, resolvedByUserId: actor.userId || null, resolvedByEmail: actor.email || null, nextEscalationAt: null, openKey: null, autoResolved: auto };
	const { count } = await prisma.incident.updateMany({ where: { id: incident.id, organisationId: incident.organisationId, status: { in: from } }, data });
	if (!count) return null;
	const updated = await prisma.incident.findUniqueOrThrow({ where: { id: incident.id } });
	const type: IncidentEventType = to === "acknowledge" ? "acknowledged" : "resolved";
	await timeline(updated, type, actor, auto ? { auto: true } : {});
	await audit(updated, to === "acknowledge" ? "incident.acknowledged" : "incident.resolved", actor, auto ? { auto: true } : {});
	const round: RoundAction = to === "acknowledge" ? "acknowledge" : "resolve";
	const sent = await notifyRound(updated, round, updated.escalationLevel, now).catch((err) => {
		consoleLog(`Incident ${updated.id} notification failed: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`);
		return { channels: 0, people: 0 };
	});
	if (sent.channels || sent.people) await timeline(updated, "notified", SYSTEM, { action: round, channels: sent.channels, people: sent.people });
	return updated;
}

export async function addNote(incident: IncidentRow, actor: IncidentActor, text: string): Promise<void> {
	await timeline(incident, "note", actor, {}, clip(text, INCIDENT_LIMITS.maxNoteLength));
	await audit(incident, "incident.note_added", actor);
}

// ------------------------------------------------------------- escalation

export type IncidentEscalationSummary = { due: number; escalated: number; finished: number };

/** Pages the next level of every triggered incident whose delay is up. Safe to run on several workers at once. */
export async function runIncidentEscalations({ now = new Date(), limit = 100 }: { now?: Date; limit?: number } = {}): Promise<IncidentEscalationSummary> {
	const due = await prisma.incident.findMany({
		where: { status: "triggered", nextEscalationAt: { lte: now } },
		orderBy: { nextEscalationAt: "asc" },
		take: limit,
		include: { policy: true },
	});
	const summary: IncidentEscalationSummary = { due: due.length, escalated: 0, finished: 0 };
	for (const incident of due) {
		try {
			const policy = incident.policy && incident.policy.organisationId === incident.organisationId ? incident.policy : null;
			const levels = readLevels(policy?.levels);
			const step = policy?.enabled ? stepAfter(levels, incident.escalationLevel, incident.escalationLoop, policy.repeat) : null;
			if (!step) {
				await prisma.incident.updateMany({ where: { id: incident.id, nextEscalationAt: incident.nextEscalationAt }, data: { nextEscalationAt: null } });
				summary.finished += 1;
				continue;
			}
			const nextAt = escalationDueAt(levels, step.level, step.loop, policy!.repeat, now);
			// Claim: only one worker moves it from the time this run read.
			const { count } = await prisma.incident.updateMany({
				where: { id: incident.id, status: "triggered", nextEscalationAt: incident.nextEscalationAt },
				data: { escalationLevel: step.level, escalationLoop: step.loop, nextEscalationAt: nextAt },
			});
			if (!count) continue;
			const { policy: _policy, ...row } = incident;
			const sent = await notifyRound({ ...row, escalationLevel: step.level, escalationLoop: step.loop }, "trigger", step.level, now);
			await timeline(incident, "escalated", SYSTEM, { level: step.level + 1, loop: step.loop, channels: sent.channels, people: sent.people });
			await audit(incident, "incident.escalated", SYSTEM, { level: step.level + 1 });
			summary.escalated += 1;
		} catch (err) {
			consoleLog(`Incident ${incident.id} escalation failed: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`);
		}
	}
	return summary;
}

/** Deletes resolved incidents (and their timeline, pages and links) resolved before `before`, and links past their expiry. */
export async function pruneIncidents(before: Date, now = new Date()): Promise<{ incidents: number; links: number }> {
	const { count: incidents } = await prisma.incident.deleteMany({ where: { status: "resolved", resolvedAt: { lt: before } } });
	const { count: links } = await prisma.incidentActionToken.deleteMany({ where: { expiresAt: { lt: now } } });
	return { incidents, links };
}
