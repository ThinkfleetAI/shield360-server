import prisma from "@/lib/prisma";
import type { ParsedReading } from "@/lib/platform/ai-accounts/ingest";
import type { AlertEventInput } from "@/lib/alerts/emit";
import { billingMonthOf } from "./extra-usage";
import { planAlert, planTransitions, type PlanState } from "./alerts";
import { prunePlanUsage, storePlanUsage } from "./record";

// SHIELD: a Claude plan-usage reading arriving on an account reading: stored
// once per account, machine and fetch, then judged against the account's
// earlier readings for the plan alerts (alerts.ts).

const STATE_SELECT = {
	fetchedAt: true,
	plan: true,
	anchorDay: true,
	fiveHourUtil: true,
	fiveHourResetsAt: true,
	fiveHourLocked: true,
	sevenDayUtil: true,
	sevenDayResetsAt: true,
	sevenDayLocked: true,
	extraEnabled: true,
	extraUsed: true,
	extraCurrency: true,
	extraCapReached: true,
} as const;

export type PlanIngestDeps = { emit: (input: AlertEventInput) => Promise<void> };

const defaultDeps: PlanIngestDeps = { emit: async (input) => (await import("@/lib/alerts/emit")).emitAlertEvent(input) };

export async function recordPlanUsage(input: { tenantId: string; organisationId: string | null; reading: ParsedReading }, deps: PlanIngestDeps = defaultDeps): Promise<void> {
	const { reading } = input;
	if (!reading.planUsage) return;
	const stored = await storePlanUsage(
		{ tenantId: input.tenantId, userName: reading.userName, hostName: reading.hostName, tool: reading.tool, plan: reading.plan, tier: reading.tier },
		reading.planUsage
	);
	if (stored && input.organisationId) {
		const current: PlanState = stored;
		const where = { databaseConfigId: input.tenantId, accountHash: stored.accountHash };
		const month = billingMonthOf(stored.fetchedAt, stored.anchorDay);
		const [previous, later, extraSeen, capSeen] = await Promise.all([
			prisma.aiPlanUsageReading.findFirst({ where: { ...where, fetchedAt: { lt: stored.fetchedAt } }, orderBy: { fetchedAt: "desc" }, select: STATE_SELECT }),
			prisma.aiPlanUsageReading.count({ where: { ...where, fetchedAt: { gt: stored.fetchedAt } } }),
			prisma.aiPlanUsageReading.count({ where: { ...where, fetchedAt: { gte: month.start, lt: stored.fetchedAt }, extraUsed: { gt: 0 } } }),
			prisma.aiPlanUsageReading.count({ where: { ...where, fetchedAt: { gte: month.start, lt: stored.fetchedAt }, extraCapReached: true } }),
		]);
		const transitions = planTransitions(current, previous, { extraSeen: extraSeen > 0, capSeen: capSeen > 0 }, later === 0);
		for (const t of transitions) {
			await deps.emit(planAlert(t, current, { organisationId: input.organisationId, tenantId: input.tenantId, accountHash: stored.accountHash }));
		}
	}
	await prunePlanUsage(input.tenantId).catch(() => 0);
}
