import prisma from "@/lib/prisma";
import { usesBase316 } from "@/lib/base316/config";
import { fairUseLimits } from "@/lib/base316/fair-use";

// SHIELD: plans (SaaS) — the plan's telemetry retention (Free 7 days, Team 30,
// Business 90, from the organization's Base316 entitlements), enforced on the
// trace and log tables. Only for organizations created at or after the
// cutoff: an organization that existed before keeps its data and its own
// setting (owner decision 2026-11-09). Reached only through
// lib/billing/plan-retention.

/** When enforcement starts; SHIELD360_PLAN_RETENTION_FROM (an ISO date-time) can set it to the deploy moment. */
export const PLAN_RETENTION_FROM = "2026-11-10T00:00:00.000Z";

export function planRetentionCutoff(env: Record<string, string | undefined> = process.env): Date {
	const raw = env.SHIELD360_PLAN_RETENTION_FROM;
	const parsed = raw ? new Date(raw) : null;
	return parsed && !Number.isNaN(parsed.getTime()) ? parsed : new Date(PLAN_RETENTION_FROM);
}

/** Whether an organization created at `createdAt` is held to its plan's retention. An unknown date never is. */
export const heldToPlanRetention = (createdAt: Date | null | undefined, cutoff = planRetentionCutoff()) => Boolean(createdAt && createdAt.getTime() >= cutoff.getTime());

/** The plan's days for the organization, or null: not hosted, created before the cutoff, or no limit. */
export async function planRetentionDays(organisationId: string): Promise<number | null> {
	if (!usesBase316()) return null;
	const organisation = await prisma.organisation.findUnique({ where: { id: organisationId }, select: { createdAt: true } });
	if (!heldToPlanRetention(organisation?.createdAt)) return null;
	const days = (await fairUseLimits(organisationId))?.retentionDays ?? null;
	return typeof days === "number" && Number.isInteger(days) && days >= 1 ? days : null;
}
