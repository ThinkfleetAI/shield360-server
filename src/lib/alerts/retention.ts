import prisma from "@/lib/prisma";

// How long alert history is kept.
//
// Closed alerts (resolved, or past their dedupe window) are deleted once
// nothing has happened on them for ALERTS_RETENTION_DAYS (90 by default),
// with their deliveries. An alert a rule still holds open is kept however old
// it is: it is still true. Delivery records are kept for 30 days on their own,
// long enough to answer "was this sent?".

export const DEFAULT_RETENTION_DAYS = 90;
export const DELIVERY_RETENTION_DAYS = 30;

export function retentionDays(env: Record<string, string | undefined> = process.env): number {
	const days = Number(env.ALERTS_RETENTION_DAYS);
	return Number.isInteger(days) && days >= 7 && days <= 3650 ? days : DEFAULT_RETENTION_DAYS;
}

export async function runAlertRetention({ now = new Date(), days = retentionDays() }: { now?: Date; days?: number } = {}) {
	const cutoff = new Date(now.getTime() - days * 86_400_000);
	const deliveryCutoff = new Date(now.getTime() - DELIVERY_RETENTION_DAYS * 86_400_000);
	const alerts = await prisma.alertEvent.deleteMany({
		where: {
			lastSeenAt: { lt: cutoff },
			OR: [{ status: "resolved" }, { openKey: null }, { ruleId: null }],
		},
	});
	const deliveries = await prisma.alertDelivery.deleteMany({
		where: { createdAt: { lt: deliveryCutoff }, status: { in: ["sent", "failed", "skipped"] } },
	});
	// SHIELD: incidents — resolved ones age out with the alerts; expired links go at once. Pages go with their incident.
	const { pruneIncidents } = await import("@/lib/incidents/engine");
	const incidents = await pruneIncidents(cutoff, now).catch(() => ({ incidents: 0, links: 0 }));
	// SHIELD: incident memory — resolution records keep a year, past their incident.
	const { pruneResolutions } = await import("@/lib/incidents/memory");
	await pruneResolutions(now).catch(() => 0);
	await prisma.incidentPage
		.deleteMany({ where: { createdAt: { lt: deliveryCutoff }, status: { in: ["sent", "failed", "skipped"] } } })
		.catch(() => undefined);
	// SHIELD: uptime monitoring — check results after 14 days, daily totals after 400.
	const { pruneUptime } = await import("@/lib/uptime/worker");
	const uptime = await pruneUptime(now).catch(() => ({ checks: 0, days: 0 }));
	// SHIELD: AI analyst — alert investigations and their findings age out on their own clock.
	const { pruneInvestigations } = await import("@/lib/platform/analyst/investigation/retention");
	await pruneInvestigations(now).catch(() => ({ findings: 0, investigations: 0 }));
	// SHIELD: error tracking — resolved or ignored issues not seen for 90 days.
	const { pruneIssues } = await import("@/lib/issues/scan");
	await pruneIssues(now).catch(() => 0);
	return {
		alertsDeleted: alerts.count,
		deliveriesDeleted: deliveries.count,
		incidentsDeleted: incidents.incidents,
		incidentLinksDeleted: incidents.links,
		uptimeChecksDeleted: uptime.checks,
		cutoff: cutoff.toISOString(),
	};
}
