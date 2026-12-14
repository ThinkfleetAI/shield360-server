import prisma from "@/lib/prisma";
import { summarizeAttempts, type AttemptsView } from "./effectiveness";

// SHIELD: virtual patching — effectiveness, the read behind Known CVEs: the
// stored day counts of one environment (always the caller's current one,
// never named by a request) as 7- and 30-day totals. Postgres only, bounded.

/** The Known CVEs screen's attempts for one environment (the caller's current one): the last 30 days of stored counts. */
export async function readAttempts(databaseConfigId: string, now = new Date()): Promise<AttemptsView> {
	const since = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - 29 * 86_400_000);
	const stats = await prisma.virtualPatchProtectionStat.findMany({
		where: { databaseConfigId, day: { gte: since } },
		select: { advisory: true, asset: true, layer: true, basis: true, day: true, monitored: true, blocked: true, clients: true },
		orderBy: { day: "desc" },
		take: 20_000,
	});
	return summarizeAttempts(stats, now);
}
