import prisma from "@/lib/prisma";

const GROUP_WINDOW_MS = 3_600_000;

/**
 * SHIELD: the finding of another alert in the same open incident, investigated
 * within the last hour, so a storm grouped into one incident costs one run.
 */
export async function groupedFinding(alertId: string, organisationId: string, now: Date): Promise<string | null> {
	const links = await prisma.incidentAlert.findMany({ where: { alertEventId: alertId, organisationId }, select: { incidentId: true }, take: 5 });
	if (!links.length) return null;
	const siblings = await prisma.incidentAlert.findMany({
		where: { incidentId: { in: links.map((l) => l.incidentId) }, organisationId, alertEventId: { not: alertId } },
		select: { alertEventId: true },
		take: 200,
	});
	if (!siblings.length) return null;
	const done = await prisma.analystInvestigation.findFirst({
		where: {
			organisationId,
			alertEventId: { in: siblings.map((s) => s.alertEventId) },
			status: "done",
			findingId: { not: null },
			finishedAt: { gte: new Date(now.getTime() - GROUP_WINDOW_MS) },
		},
		select: { findingId: true },
		orderBy: { finishedAt: "desc" },
	});
	return done?.findingId ?? null;
}
