import prisma from "@/lib/prisma";
import { isAlertSeverity, severityAtLeast } from "@/lib/alerts/kinds";
import { queueNotification, type AlertRow, type Route } from "@/lib/alerts/store";

// Where an emitted alert is sent: to the channels of every enabled "event"
// rule in its project whose kinds and minimum severity it matches. An alert
// with no project (organisation-wide) matches the event rules of every
// project in its organisation.

export type EventRuleParams = { kinds: string[]; minSeverity: "info" | "warning" | "critical" };

export function eventRuleMatches(params: unknown, alert: { kind: string; severity: string }): boolean {
	const p = (params || {}) as Partial<EventRuleParams>;
	const kinds = Array.isArray(p.kinds) ? p.kinds : [];
	const kindMatches = kinds.includes("*") || kinds.includes(alert.kind);
	if (!kindMatches || !isAlertSeverity(alert.severity)) return false;
	const floor = isAlertSeverity(p.minSeverity) ? p.minSeverity : "info";
	return severityAtLeast(alert.severity, floor);
}

/** The project a config belongs to, when that project is in the organisation. */
async function projectOfConfig(organisationId: string, databaseConfigId: string): Promise<string | null> {
	const config = await prisma.databaseConfig.findUnique({
		where: { id: databaseConfigId },
		select: { projectId: true, project: { select: { organisationId: true } } },
	});
	return config?.project?.organisationId === organisationId ? config.projectId : null;
}

export async function routeEventAlert(alert: AlertRow, now: Date): Promise<number> {
	let projectId = alert.projectId;
	if (!projectId && alert.databaseConfigId) {
		projectId = await projectOfConfig(alert.organisationId, alert.databaseConfigId);
		if (projectId) await prisma.alertEvent.update({ where: { id: alert.id }, data: { projectId } });
	}
	const rules = await prisma.alertRule.findMany({
		where: {
			organisationId: alert.organisationId,
			type: "event",
			enabled: true,
			...(projectId ? { projectId } : {}),
		},
		// SHIELD: the rule's project, whose maintenance windows apply.
		select: { id: true, params: true, channelIds: true, quietHours: true, projectId: true },
	});
	const routes: Route[] = rules
		.filter((rule) => eventRuleMatches(rule.params, alert))
		.map((rule) => ({ ruleId: rule.id, channelIds: rule.channelIds, quietHours: rule.quietHours, projectId: rule.projectId }));
	// SHIELD: span rules — an alert a rule raised goes to that rule's own
	// channels too. Looked up in the alert's organisation (and project, when it
	// has one), so a rule id from elsewhere reaches nothing.
	if (alert.ruleId) {
		const own = await prisma.alertRule.findFirst({
			where: { id: alert.ruleId, organisationId: alert.organisationId, enabled: true, type: { not: "event" }, ...(projectId ? { projectId } : {}) },
			select: { id: true, channelIds: true, quietHours: true, projectId: true, flapping: true },
		});
		if (own && !routes.some((r) => r.ruleId === own.id)) {
			routes.push({ ruleId: own.id, channelIds: own.channelIds, quietHours: own.quietHours, projectId: own.projectId, flapping: !!own.flapping });
		}
	}
	if (!routes.length) return 0;
	const queued = await queueNotification(alert, routes, "fire", now);
	if (queued) {
		await prisma.alertRule.updateMany({ where: { id: { in: routes.map((r) => r.ruleId!) } }, data: { lastNotifiedAt: now } });
	}
	return queued;
}
