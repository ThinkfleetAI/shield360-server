"use client";

import { useMemo } from "react";
import { useSession } from "next-auth/react";
import { SIDEBAR_ITEMS } from "@/constants/sidebar";
import { SIDEBAR_ITEMS_V2 } from "@/constants/sidebar-v2";
// SHIELD: licensing — hide the Licence entry where no licence is required.
import { useLicenseSnapshot } from "@/components/(playground)/license/license-status-provider";
// SHIELD: demo — pages left out of the navigation in the public demo.
import { useDemoSnapshot } from "@/components/(playground)/demo/demo-banner";
// SHIELD: super admin — Settings → Super admin, for platform administrators only.
import { usePlatformAdmin } from "@/components/(playground)/super-admin/platform-admin-provider";
// SHIELD: product modules — an Auditor's sidebar holds Compliance and the platform only.
import { useModuleAccess, type ModuleAccess } from "@/features/module-access";
import { withoutHiddenModules } from "@/lib/modules/sidebar";
import { ROLE_VIEWS, hiddenFromRoleView } from "@/lib/modules/role-views";
import { filterHubs } from "@/lib/navigation/hub-filter";
// SHIELD: Settings by subscription — a hosted organisation's Settings menu lists what its plan includes.
import { useEnterpriseFeatureAccess } from "@/components/enterprise-feature-access-provider";
import { withoutUnsubscribedSettings } from "@/lib/navigation/settings-visibility";
import { SidebarActionItem, SidebarItemProps } from "@/types/sidebar";
import { useNavV2 } from "./nav-version";
// SHIELD: workspaces — the sidebar shows one workspace's menu at a time.
import { useWorkspace } from "@/components/(playground)/workspaces/workspace-context";
import { WORKSPACE_MENUS } from "@/constants/workspace-menus";
import { buildWorkspaceMenu } from "@/lib/workspaces/menu";
import type { WorkspaceId } from "@/lib/workspaces/catalog";

// SHIELD: navigation v2 — the navigation one person may see. The sidebar, the
// command palette, hub tabs and the settings menu all read this, so a page
// hidden from someone is hidden everywhere.

/**
 * Drop the links that only mean something in the hosted edition.
 *
 * Billing and team membership belong to Base316, so an installed deployment
 * has nothing behind them — and the pages themselves 404 there. Filtering the
 * list once, here, keeps every reader of it honest: the command palette walks
 * the same array. A hub's tabs are filtered the same way.
 */
export const withoutCloudOnly = (
	items: SidebarItemProps[],
	isCloud: boolean,
	licenseRequired = false,
	inDemo = false,
	platformAdmin = false
): SidebarItemProps[] => {
	if (isCloud && licenseRequired && !inDemo && platformAdmin) return items;
	// SHIELD: licenseOnly items follow the same filter as cloudOnly ones, and
	// hiddenInDemo items drop out in the public demo.
	const keep = (item: SidebarActionItem) =>
		(isCloud || !item.cloudOnly) && (licenseRequired || !item.licenseOnly) && !(inDemo && item.hiddenInDemo) &&
		// SHIELD: usage true-up — billedOnly: hosted or licensed, either.
		(isCloud || licenseRequired || !item.billedOnly) &&
		(platformAdmin || !item.platformAdminOnly) &&
		(!isCloud || platformAdmin || !item.cloudPlatformAdminOnly);
	const keepWithTabs = (items: SidebarActionItem[]) => filterHubs(items, keep);
	return items.filter((item) => item.type === "section" || !(inDemo && item.hiddenInDemo)).map((item) => {
		if (item.type !== "section") return item;
		return {
			...item,
			...(item.children ? { children: keepWithTabs(item.children) } : {}),
			...(item.groups
				? {
					groups: item.groups.map((group) => ({
						...group,
						children: keepWithTabs(group.children),
					})),
				}
				: {}),
		};
	});
};

/**
 * SHIELD: Settings by subscription — the navigation one person may see, from
 * what the hooks below read. Pure, so the rules can be tested without the
 * providers.
 */
export function visibleNavItems(input: {
	navV2: boolean;
	isCloud: boolean;
	licenseRequired: boolean;
	inDemo: boolean;
	platformAdmin: boolean;
	moduleAccess: Pick<ModuleAccess, "auditor" | "channel" | "holds" | "lockedModuleFor"> & Partial<Pick<ModuleAccess, "roleView">>;
	/** Routes of sold features the plan leaves out (hosted only). */
	lockedRoutePrefixes: readonly string[];
	/** SHIELD: workspaces — the workspace whose menu to show; "none" for someone given no workspace (Settings only); absent shows everything. */
	workspace?: WorkspaceId | "none" | null;
}): SidebarItemProps[] {
	const all = allVisibleNavItems(input);
	// SHIELD: workspace isolation — a workspace's own copies show only in its menu.
	if (!input.navV2 || !input.workspace) return withoutWorkspaceOnly(all);
	return buildWorkspaceMenu(all, input.workspace === "none" ? [] : WORKSPACE_MENUS[input.workspace]);
}

/** SHIELD: workspace isolation — the menu without the items only a workspace's menu shows (SidebarActionItem.workspaceOnly). */
export function withoutWorkspaceOnly(items: SidebarItemProps[]): SidebarItemProps[] {
	const keep = (list: SidebarActionItem[]) => list.filter((item) => !item.workspaceOnly);
	return items
		.filter((item) => item.type === "section" || !item.workspaceOnly)
		.map((item) =>
			item.type !== "section"
				? item
				: {
						...item,
						...(item.children ? { children: keep(item.children) } : {}),
						...(item.groups ? { groups: item.groups.map((group) => ({ ...group, children: keep(group.children) })) } : {}),
					}
		);
}

function allVisibleNavItems(input: Parameters<typeof visibleNavItems>[0]): SidebarItemProps[] {
	const { moduleAccess } = input;
	let shown = withoutCloudOnly(input.navV2 ? SIDEBAR_ITEMS_V2 : SIDEBAR_ITEMS, input.isCloud, input.licenseRequired, input.inDemo, input.platformAdmin);
	// Hosted only: a self-hosted deployment's Settings menu is unchanged.
	if (moduleAccess.channel === "hosted") {
		shown = withoutUnsubscribedSettings(shown, {
			lockedModuleFor: (link) => moduleAccess.lockedModuleFor(link),
			lockedRoutePrefixes: input.lockedRoutePrefixes,
			holds: moduleAccess.holds,
		});
	}
	// SHIELD: role views — an Auditor's and finance staff's menu holds their part only.
	const roleView = moduleAccess.roleView ?? (moduleAccess.auditor ? "auditor" : null);
	if (!roleView) return shown;
	const hidden = (link: string) => moduleAccess.lockedModuleFor(link) !== null || hiddenFromRoleView(roleView, link);
	if (!input.navV2) return withoutHiddenModules(shown, (link) => moduleAccess.lockedModuleFor(link) !== null);
	const headings = ROLE_VIEWS[roleView].sections;
	return withoutHiddenModules(shown.filter((item) => item.type !== "section" || headings.includes(item.id || "")), hidden);
}

/**
 * The navigation one person may see. By default, the current workspace's
 * menu when workspaces are on; `allWorkspaces` returns every page they may
 * see, for the command palette.
 */
export function useNavItems(options: { allWorkspaces?: boolean } = {}): SidebarItemProps[] {
	// Tenancy, plans and invoices live in Base316, and only the hosted edition
	// has one. The signal is the Base316 session the sign-in produced, because
	// the edition itself is a server setting a client component cannot read.
	const { data: session } = useSession();
	const isCloud = Boolean((session as { base316Token?: string } | null)?.base316Token);
	const { required: licenseRequired } = useLicenseSnapshot();
	const navV2 = useNavV2();
	const inDemo = Boolean(useDemoSnapshot());
	const platformAdmin = usePlatformAdmin();
	const moduleAccess = useModuleAccess();
	// SHIELD: Settings by subscription — joined, so a snapshot without prefixes
	// (a fresh empty array each render) keeps the list stable.
	const lockedPrefixes = useEnterpriseFeatureAccess().lockedRoutePrefixes.join("\n");
	const { enabled, current } = useWorkspace();
	const workspace = options.allWorkspaces || !enabled ? null : (current ?? "none");
	return useMemo(
		() =>
			visibleNavItems({
				navV2,
				isCloud,
				licenseRequired,
				inDemo,
				platformAdmin,
				moduleAccess,
				lockedRoutePrefixes: lockedPrefixes ? lockedPrefixes.split("\n") : [],
				workspace,
			}),
		[navV2, isCloud, licenseRequired, inDemo, platformAdmin, moduleAccess, lockedPrefixes, workspace]
	);
}
