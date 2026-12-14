import { useMemo } from "react";
import { useEnterpriseFeatureAccess } from "@/components/enterprise-feature-access-provider";
import { moduleAccessOf, type ModuleAccess } from "@/lib/modules/access";

// SHIELD: product modules — the current organisation's modules, for client
// components (sidebar locks, Home teasers). Presentation only.

export type { ModuleAccess };

export function useModuleAccess(): ModuleAccess {
	const { modules } = useEnterpriseFeatureAccess();
	return useMemo(() => moduleAccessOf(modules), [modules]);
}
