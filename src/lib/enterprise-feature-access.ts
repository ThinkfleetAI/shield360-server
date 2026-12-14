import type { ModuleAccessSnapshot } from "@/lib/modules/snapshot";

export type EnterpriseFeatureOrganisation = {
	id: string;
	name: string;
	role: string;
	plan?: string;
	status?: string;
	isCurrent?: boolean;
};

export type EnterpriseFeatureAccount = EnterpriseFeatureOrganisation;

/** Presentation only: the server enforces every limit and feature itself. */
export type EnterpriseFeaturePlanSummary = {
	/** What applies now (a cancelled subscription shows its fallback). */
	key: string;
	status: string;
	trialEndsAt: string | null;
	currentPeriodEnd: string | null;
	cancelAtPeriodEnd: boolean;
	/** Null means unlimited. */
	limits: Record<string, number | null>;
};

export type EnterpriseFeatureAccessSnapshot = {
	accounts: EnterpriseFeatureOrganisation[];
	selectedAccountId: string;
	accessByAccountId: Record<string, Record<string, boolean | undefined>>;
	/** Sidebar routes whose feature the current plan does not include. */
	lockedRoutePrefixes?: string[];
	plan?: EnterpriseFeaturePlanSummary;
	/** SHIELD: product modules — which modules the current organisation holds (lib/modules/snapshot.ts). */
	modules?: ModuleAccessSnapshot;
};

const EMPTY: EnterpriseFeatureAccessSnapshot = {
	accounts: [],
	selectedAccountId: "",
	accessByAccountId: {},
};

/**
 * What the UI may show as included. Empty — everything shown — except in the
 * hosted SaaS, where the current organisation's plan record fills it.
 */
export async function getEnterpriseFeatureAccessSnapshot(): Promise<EnterpriseFeatureAccessSnapshot> {
	// SHIELD: product modules — hosted and self-hosted alike; empty (nothing
	// locked) wherever modules are not sold.
	const { moduleAccessSnapshot, OPEN_MODULE_SNAPSHOT } = await import("@/lib/modules/snapshot");
	const modules = await moduleAccessSnapshot();
	const withModules = (snapshot: EnterpriseFeatureAccessSnapshot) =>
		modules === OPEN_MODULE_SNAPSHOT ? snapshot : { ...snapshot, modules };
	const { isCloudEdition } = await import("@/lib/edition");
	if (!isCloudEdition()) return withModules({ ...EMPTY });
	try {
		// SHIELD: plans — the hosted plan, read from the local plan record.
		const { hostedAccessSnapshot } = await import("@/lib/base316/access-snapshot");
		return withModules((await hostedAccessSnapshot()) ?? { ...EMPTY });
	} catch {
		// Presentation only: a failure shows everything, and the server still refuses.
		return withModules({ ...EMPTY });
	}
}
