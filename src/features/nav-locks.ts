import { useCallback } from "react";
import { useEnterpriseFeatureAccess } from "@/components/enterprise-feature-access-provider";
import { useModuleAccess } from "@/features/module-access";
import type { ModuleId } from "@/lib/modules/catalog";

/**
 * Whether a sidebar link leads to something the current plan does not include.
 * Never locked in CE or self-hosted builds, whose snapshot is empty; in the
 * hosted SaaS the snapshot lists the routes of features the plan leaves out.
 * SHIELD: product modules — also locked when the page is part of a module the
 * organisation does not hold (hosted, or self-hosted under licence).
 */
export function useIsNavLinkLocked(link?: string): boolean {
	return useNavLinkLockCheck()(link);
}

/**
 * SHIELD: navigation v3 — the same check as useIsNavLinkLocked, as a function,
 * for asking about many links at once (is a whole product area locked?).
 */
export function useNavLinkLockCheck(): (link?: string) => boolean {
	const { lockedRoutePrefixes } = useEnterpriseFeatureAccess();
	const { lockedModuleFor } = useModuleAccess();
	return useCallback(
		(link?: string) => {
			if (lockedModuleFor(link)) return true;
			if (!link || !lockedRoutePrefixes.length) return false;
			return lockedRoutePrefixes.some((prefix) => link === prefix || link.startsWith(`${prefix}/`));
		},
		[lockedModuleFor, lockedRoutePrefixes]
	);
}

/** SHIELD: product modules — the module a sidebar link needs and the organisation lacks, for the upsell. */
export function useNavLinkLockedModule(link?: string): ModuleId | null {
	return useModuleAccess().lockedModuleFor(link);
}
