"use client";

import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import type { EnterpriseFeatureAccessSnapshot } from "@/lib/enterprise-feature-access";
import { usePathname } from "next/navigation";
import { UpgradePromptHost } from "@/components/upgrade-prompt";
import ModuleUpgradePanel from "@/components/module-upgrade-panel";
import { ModuleReadOnlyBanner, ModuleSeatBanner, UsageThresholdBanner } from "@/components/module-page-banners";
import { moduleAccessOf } from "@/lib/modules/access";

// What the UI shows as included. The snapshot is empty in every edition but
// the hosted SaaS, and an empty snapshot shows everything: CE behaviour is
// unchanged. In the SaaS the server fills it from the organisation's plan
// record. Presentation only — routes enforce features and limits themselves.

type AccessContext = {
	snapshot: EnterpriseFeatureAccessSnapshot;
	selectedAccountId: string;
	setSelectedAccountId: (id: string) => void;
};

const EMPTY: EnterpriseFeatureAccessSnapshot = { accounts: [], selectedAccountId: "", accessByAccountId: {} };

const Context = createContext<AccessContext>({
	snapshot: EMPTY,
	selectedAccountId: "",
	setSelectedAccountId: () => {},
});

export function EnterpriseFeatureAccessProvider({
	children,
	snapshot,
}: {
	children: ReactNode;
	snapshot: EnterpriseFeatureAccessSnapshot;
}) {
	const [selectedAccountId, setSelectedAccountId] = useState(snapshot?.selectedAccountId || "");
	const value = useMemo(
		() => ({ snapshot: snapshot || EMPTY, selectedAccountId, setSelectedAccountId }),
		[snapshot, selectedAccountId]
	);
	return (
		<Context.Provider value={value}>
			{children}
			<UpgradePromptHost selfHosted={snapshot?.modules?.channel === "self-hosted"} />
		</Context.Provider>
	);
}

/**
 * SHIELD: product modules — a page of a module the organisation does not hold
 * shows the upgrade panel instead. Nothing is ever gated where modules are not
 * sold (the snapshot carries no modules).
 */
export function EnterpriseFeatureRouteGate({ children }: { children: ReactNode }) {
	const pathname = usePathname();
	const { snapshot } = useContext(Context);
	const access = moduleAccessOf(snapshot.modules);
	// SHIELD: workspaces — a page outside every workspace the person was given
	// is refused, plan or not (an Engineering-only role on /security/logs).
	const refused = access.workspaceRefusedFor(pathname);
	if (refused) return <ModuleUpgradePanel module={refused} channel={access.channel} roleView={access.roleView} workspaceRefused />;
	const locked = access.lockedModuleFor(pathname);
	if (locked) return <ModuleUpgradePanel module={locked} channel={access.channel} roleView={access.roleView} />;
	// SHIELD: product modules — a read-only page (discovery, or legal holds
	// without Compliance) says so; owners and admins see seat overages.
	if (!access.enforced) return <>{children}</>;
	return (
		<>
			<ModuleSeatBanner access={access} />
			{/* SHIELD: usage metering — monitored people and production apps at 90% and 100%. */}
			<UsageThresholdBanner access={access} />
			{pathname ? <ModuleReadOnlyBanner access={access} pathname={pathname} /> : null}
			<div className="flex min-h-0 flex-1 flex-col">{children}</div>
		</>
	);
}

export function useEnterpriseFeatureAccess() {
	const { snapshot, selectedAccountId, setSelectedAccountId } = useContext(Context);
	const accessByAccountId = snapshot.accessByAccountId || {};
	return {
		accounts: snapshot.accounts || [],
		selectedAccountId,
		selectedAccount: (snapshot.accounts || []).find((a) => a.id === selectedAccountId) || null,
		accessByAccountId,
		plan: snapshot.plan || null,
		lockedRoutePrefixes: snapshot.lockedRoutePrefixes || [],
		// SHIELD: product modules — undefined wherever modules are not sold.
		modules: snapshot.modules,
		setSelectedAccountId,
		/** Unknown features are shown: the server is what refuses. */
		hasFeatureAccess: (featureId: string) => accessByAccountId[selectedAccountId]?.[featureId] !== false,
	};
}
