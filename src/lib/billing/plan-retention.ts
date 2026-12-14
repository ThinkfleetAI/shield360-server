import { isCloudEdition } from "@/lib/edition";

// SHIELD: plans — the neutral extension point for the plan's telemetry
// retention. Only the hosted SaaS has one (lib/base316/plan-retention.ts);
// everywhere else — the community edition, a self-hosted install — there is
// none and nothing is capped, without loading any billing code. Never throws:
// when the plan cannot be read nothing is capped.

/** The days the organization's plan keeps telemetry, or null when it does not limit them. */
export async function planRetentionDays(organisationId: string | null | undefined): Promise<number | null> {
	if (!organisationId || !isCloudEdition()) return null;
	try {
		const impl = await import("@/lib/base316/plan-retention");
		return await impl.planRetentionDays(organisationId);
	} catch {
		return null;
	}
}
