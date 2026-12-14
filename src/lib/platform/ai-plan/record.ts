import prisma from "@/lib/prisma";
import type { PlanUsageReading } from "./reading";

// SHIELD: storing a Claude plan-usage reading. One row per account, machine
// and fetch: the collector re-sends the same cached fetch every pass until
// Claude Code fetches again, and those repeats are dropped here.

/** Readings older than this are deleted. */
export const PLAN_USAGE_RETENTION_DAYS = 400;

export type PlanReadingContext = {
	tenantId: string;
	userName: string;
	hostName: string;
	tool: string;
	plan: string;
	tier: string;
};

/** The row a reading is stored as. Pure. */
export function planUsageRow(ctx: PlanReadingContext, r: PlanUsageReading) {
	return {
		databaseConfigId: ctx.tenantId,
		accountHash: r.accountHash,
		userName: ctx.userName,
		hostName: ctx.hostName,
		tool: ctx.tool,
		plan: ctx.plan,
		tier: ctx.tier,
		fetchedAt: r.fetchedAt,
		anchorDay: r.anchorDay,
		fiveHourUtil: r.fiveHour?.utilization ?? null,
		fiveHourResetsAt: r.fiveHour?.resetsAt ?? null,
		fiveHourLocked: r.fiveHour?.lockedReason ?? "",
		sevenDayUtil: r.sevenDay?.utilization ?? null,
		sevenDayResetsAt: r.sevenDay?.resetsAt ?? null,
		sevenDayLocked: r.sevenDay?.lockedReason ?? "",
		extraStatus: r.extra.status,
		extraEnabled: r.extra.enabled,
		extraUsed: r.extra.used,
		extraCurrency: r.extra.currency,
		extraMonthlyLimit: r.extra.monthlyLimit,
		extraCapReached: r.extra.capReached,
	};
}

export type StoredPlanRow = ReturnType<typeof planUsageRow>;

/**
 * Stores a reading. Returns the row when it is new, null when this machine
 * already sent this fetch.
 */
export async function storePlanUsage(ctx: PlanReadingContext, reading: PlanUsageReading): Promise<StoredPlanRow | null> {
	const data = planUsageRow(ctx, reading);
	try {
		await prisma.aiPlanUsageReading.create({ data });
		return data;
	} catch (err) {
		if ((err as { code?: string })?.code === "P2002") return null;
		throw err;
	}
}

const lastPrune = new Map<string, number>();

export async function prunePlanUsage(tenantId: string, now = new Date()): Promise<number> {
	const last = lastPrune.get(tenantId) ?? 0;
	if (now.getTime() - last < 60 * 60_000) return 0;
	lastPrune.set(tenantId, now.getTime());
	const cutoff = new Date(now.getTime() - PLAN_USAGE_RETENTION_DAYS * 86_400_000);
	const { count } = await prisma.aiPlanUsageReading.deleteMany({
		where: { databaseConfigId: tenantId, fetchedAt: { lt: cutoff } },
	});
	return count;
}
