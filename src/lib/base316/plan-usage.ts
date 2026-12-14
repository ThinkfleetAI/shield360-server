import prisma from "@/lib/prisma";
import { usage } from "@/lib/base316/limits";
import type { PlanSnapshot } from "@/lib/base316/plan-record";
import { saasTierOf } from "@/lib/base316/plans";
import { snapshotId } from "@/lib/usage/store";
import { monthOf } from "@/lib/usage/shared";
import type { BillingContext } from "@/components/base316/plan-picker";

// SHIELD: plans (SaaS base + add-ons) — what Settings → Billing shows about
// the plan held: its tier (for the plan picker) and what is used
// against the allowances. Server only.

/**
 * The tier and interval held, from the plan record. SHIELD: plans (SaaS) —
 * the add-ons are Base316 addons on the subscription, read live by the
 * picker (api/billing/addons), not from the record.
 */
export function billingContextOf(snapshot: PlanSnapshot | null, planKey: string | null | undefined): BillingContext {
	const tier = snapshot?.saasTier ?? null;
	return {
		saasTier: tier,
		interval: tier ? saasTierOf(planKey)?.interval ?? null : null,
		// SHIELD: security-first pricing — which catalog the plan held is from.
		catalog: snapshot?.saasCatalog ?? "legacy",
		currentPeriodEnd: snapshot?.currentPeriodEnd ? snapshot.currentPeriodEnd.toISOString() : null,
		// SHIELD: plans (SaaS module add-ons) — what the organisation holds now,
		// so a module add-on it already has (a grandfathered tier, Enterprise)
		// shows as included rather than for sale.
		modules: snapshot ? [...snapshot.modules] : [],
	};
}

/** Production apps this month (the usage job's count) and computers enrolled now. */
export async function allowanceUsage(organisationId: string, now: Date = new Date()): Promise<{ productionApps: number; computers: number }> {
	const [row, computers] = await Promise.all([
		prisma.usageSnapshot
			.findUnique({ where: { id: snapshotId(organisationId, monthOf(now)) }, select: { productionApps: true } })
			.catch(() => null),
		usage(organisationId, "devices").catch(() => 0),
	]);
	return { productionApps: row?.productionApps ?? 0, computers };
}
