// SHIELD: NAIC AI system register — what the inventory, the routes and other
// governance features read.
//
// Other features key on the AI inventory asset key. To read the register:
//   getSystemRegister(databaseConfigId) — every profile with its tier, and
//     the organisation's methodology;
//   the inventory's own `aiSystem` summary on each asset (getInventory), for
//     the operation areas, model types, impact, status and tier.

import { normalizeVendor } from "@/lib/platform/collector/ai-catalog";
import type { RegisteredProfile } from "@/lib/platform/governance/inventory/assemble";
import { loadProfiles, methodologyForConfig } from "./store";
import { computeInherentRisk, effectiveRisk, summarise } from "./tiering";
import type { RiskMethodology, SystemProfile, TierResult } from "./types";

export type ProfileView = SystemProfile & {
	/** The computed tier before controls, with its reasons. */
	inherent: TierResult;
	/** The tier reported: the override when there is one, else the inherent tier. */
	effectiveRisk: SystemProfile["riskOverride"];
};

export function profileView(profile: SystemProfile, methodology: RiskMethodology | null): ProfileView {
	const inherent = computeInherentRisk(profile, methodology);
	return { ...profile, inherent, effectiveRisk: effectiveRisk(profile, inherent.tier) };
}

/** The vendor the inventory lists a registered entry under. */
export function vendorOf(profile: Pick<SystemProfile, "vendorKey" | "vendorName">): string {
	if (profile.vendorKey?.startsWith("vendor:")) return profile.vendorKey.slice("vendor:".length);
	return profile.vendorName ? normalizeVendor(profile.vendorName) : "";
}

/** Every profile in a database config, as the inventory assembles them. */
export async function inventoryProfiles(databaseConfigId: string): Promise<Map<string, RegisteredProfile>> {
	const [profiles, methodology] = await Promise.all([loadProfiles(databaseConfigId), methodologyForConfig(databaseConfigId)]);
	const out = new Map<string, RegisteredProfile>();
	for (const [key, profile] of Array.from(profiles.entries())) {
		out.set(key, { summary: summarise(profile, methodology), name: profile.name, vendor: vendorOf(profile) });
	}
	return out;
}

export type SystemRegister = { methodology: RiskMethodology; profiles: Map<string, ProfileView> };

/** Every profile in a database config with its tier, and the methodology that applies. */
export async function getSystemRegister(databaseConfigId: string): Promise<SystemRegister> {
	const [profiles, methodology] = await Promise.all([loadProfiles(databaseConfigId), methodologyForConfig(databaseConfigId)]);
	const views = new Map<string, ProfileView>();
	for (const [key, profile] of Array.from(profiles.entries())) views.set(key, profileView(profile, methodology));
	return { methodology, profiles: views };
}
