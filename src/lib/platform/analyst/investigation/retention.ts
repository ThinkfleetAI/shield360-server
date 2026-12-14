import prisma from "@/lib/prisma";

// SHIELD: AI analyst — how long alert investigations are kept.
//
// An investigation's finding is the analyst's text about one alert. It is
// deleted ANALYST_INVESTIGATION_RETENTION_DAYS (90 by default, 7 to 3650)
// after it was written, whether or not its alert is still kept; the queue
// rows that finished before then go with it. Run with the alert retention job.

export const DEFAULT_INVESTIGATION_RETENTION_DAYS = 90;

export function investigationRetentionDays(env: Record<string, string | undefined> = process.env): number {
	const days = Number(env.ANALYST_INVESTIGATION_RETENTION_DAYS);
	return Number.isInteger(days) && days >= 7 && days <= 3650 ? days : DEFAULT_INVESTIGATION_RETENTION_DAYS;
}

export async function pruneInvestigations(now = new Date(), days = investigationRetentionDays()): Promise<{ findings: number; investigations: number }> {
	const cutoff = new Date(now.getTime() - days * 86_400_000);
	const investigations = await prisma.analystInvestigation.deleteMany({
		where: { status: { in: ["done", "skipped", "failed"] }, finishedAt: { lt: cutoff } },
	});
	// SHIELD: AI investigator — a case's investigation goes with the same finding kind.
	await prisma.analystCaseInvestigation.deleteMany({ where: { status: { in: ["done", "skipped", "failed"] }, finishedAt: { lt: cutoff } } });
	const findings = await prisma.analystFinding.deleteMany({ where: { kind: "investigation", createdAt: { lt: cutoff } } });
	return { findings: findings.count, investigations: investigations.count };
}
