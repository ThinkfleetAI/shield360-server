import prisma from "@/lib/prisma";
import type { TenantSubscription } from "@/lib/platform/collector/cost";
import { PLAN_READING_LOOKBACK_MS, composePlanCharges, type PlanCharges } from "./extra-usage";

// SHIELD: the window's plan charges — receipts entered under Subscriptions and
// Claude extra usage Anthropic reported to Claude Code — from the database.
// The rules are composePlanCharges'; this only reads its inputs.

export async function loadPlanCharges(tenantId: string, window: { start: Date; end: Date }, subscriptions: TenantSubscription[]): Promise<PlanCharges> {
	// Readings from before the window too: a rise inside it is measured from
	// the last total seen before it.
	const since = new Date(window.start.getTime() - PLAN_READING_LOOKBACK_MS);
	const [readings, handCharges] = await Promise.all([
		Promise.resolve()
			.then(() =>
				prisma.aiPlanUsageReading.findMany({
					where: {
						databaseConfigId: tenantId,
						fetchedAt: { gte: since, lte: window.end },
						extraUsed: { not: null },
					},
					select: {
						accountHash: true,
						userName: true,
						hostName: true,
						plan: true,
						fetchedAt: true,
						anchorDay: true,
						extraUsed: true,
						extraCurrency: true,
					},
					orderBy: { fetchedAt: "asc" },
					take: 50_000,
				})
			)
			// Before the migration has run there is nothing reported, not an error.
			.catch(() => []),
		prisma.subscriptionCharge.findMany({
			// Receipts from the months the window touches, for reconciliation.
			where: {
				subscription: { databaseConfigId: tenantId },
				chargedAt: {
					gte: since,
					lte: new Date(window.end.getTime() + 32 * 86_400_000),
				},
			},
			orderBy: { chargedAt: "asc" },
		}),
	]);
	return composePlanCharges({
		window,
		subscriptions,
		readings: readings.map((r) => ({
			accountHash: r.accountHash,
			userName: r.userName,
			hostName: r.hostName,
			plan: r.plan,
			fetchedAt: r.fetchedAt,
			anchorDay: r.anchorDay,
			used: r.extraUsed,
			currency: r.extraCurrency,
		})),
		handCharges: handCharges.map((c) => ({
			id: c.id,
			subscriptionId: c.subscriptionId,
			amount: c.amount,
			chargedAt: c.chargedAt,
			kind: c.kind,
			note: c.note,
			userName: c.userName ?? "",
		})),
	});
}
