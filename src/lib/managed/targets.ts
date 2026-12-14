import { providerGrantEnded } from "@/lib/managed/policy";
import { dueAtFor, targetFor, tierOf, type ManagedTier } from "@/lib/managed/tiers";

// SHIELD: managed tiers — the response target a finding gets when it is
// opened, from the organisation's current grant (its tier and overrides) and
// the organisation's time zone for business hours. Stored on the finding, so
// a later change of tier never moves a clock that is already running.

const db = async () => (await import("@/lib/prisma")).default;

export type FindingTargetFields = { targetMinutes: number | null; targetBusinessHours: boolean; dueAt: Date | null };

const NO_TARGET: FindingTargetFields = { targetMinutes: null, targetBusinessHours: false, dueAt: null };

/** The organisation's current grant: its id, provider, tier and target overrides; null when none lets anybody in. */
export async function currentGrantTier(organisationId: string, now = new Date()): Promise<{ id: string; providerKey: string; tier: ManagedTier; responseTargets: unknown } | null> {
	const prisma = await db();
	const grants = await prisma.providerGrant.findMany({
		where: { organisationId, revokedAt: null, expiresAt: { gt: now } },
		select: { id: true, providerKey: true, expiresAt: true, revokedAt: true, tier: true, responseTargets: true },
		orderBy: { expiresAt: "desc" },
		take: 5,
	});
	const grant = grants.find((g) => !providerGrantEnded(g, now));
	return grant ? { id: grant.id, providerKey: grant.providerKey, tier: tierOf(grant.tier), responseTargets: grant.responseTargets } : null;
}

/** The target fields for a finding of `severity` opened now; none without a current grant or a target for it. */
export async function findingTargetFields(organisationId: string, severity: string, now = new Date()): Promise<FindingTargetFields> {
	try {
		const grant = await currentGrantTier(organisationId, now);
		if (!grant) return NO_TARGET;
		const target = targetFor(grant.tier, grant.responseTargets, severity);
		if (!target) return NO_TARGET;
		const prisma = await db();
		const org = target.businessHours ? await prisma.organisation.findUnique({ where: { id: organisationId }, select: { timezone: true } }) : null;
		return { targetMinutes: target.minutes, targetBusinessHours: target.businessHours, dueAt: dueAtFor(now, target, org?.timezone) };
	} catch {
		// A finding is never lost for want of a target.
		return NO_TARGET;
	}
}
