import prisma from "@/lib/prisma";
import { PROMOTE_COOLDOWN_DAYS } from "./promote";

// SHIELD: virtual patching — automatic promotion, the read behind Known CVEs:
// how many protections of one environment (always the caller's current one)
// promotion holds in block, and how many it stepped back in the last 30 days.

export async function readPromotionView(databaseConfigId: string, now = new Date()): Promise<{ promoted: number; demoted: number }> {
	const since = new Date(now.getTime() - PROMOTE_COOLDOWN_DAYS * 86_400_000);
	const [promoted, demoted] = await Promise.all([
		prisma.virtualPatchProtection.count({ where: { databaseConfigId, retiredAt: null, mode: "block", promotedAt: { not: null } } }),
		prisma.virtualPatchProtection.count({ where: { databaseConfigId, demotedAt: { gte: since } } }),
	]);
	return { promoted, demoted };
}
