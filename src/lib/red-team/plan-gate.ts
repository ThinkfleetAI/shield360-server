import { entitled } from "@/lib/rbac/entitlements";

// SHIELD: red team — sold on Business and up (security-first pricing, OWNER
// 2026-11-20). RED_TEAM_FEATURE is the sold-feature id the plan catalog
// (lib/base316/plans.ts SOLD_FEATURES, and the tiers' `features`) maps to the
// plans that include it; until the catalog names it, the subscription
// provider answers for it (an unknown feature is allowed, loudly), so nothing
// is refused before pricing ships. Self-hosted: always included.
//
// Only starting new work is gated: turning red teaming on, adding or
// verifying a host, creating, claiming, analyzing or fixing a run. Stopping a
// run, the kill switch, turning it off, the reads, and an in-progress run's
// reports never are: a plan change must never leave attack traffic running
// that nobody may stop, or hide what a run already found.

export const RED_TEAM_FEATURE = "red_team";

/** A 402 when the organization's plan does not include red team; null when it does. */
export async function redTeamPlanRefusal(request: Request): Promise<Response | null> {
	return entitled(RED_TEAM_FEATURE, request);
}
