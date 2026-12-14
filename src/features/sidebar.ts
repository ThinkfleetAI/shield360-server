import { SidebarActionItem } from "@/types/sidebar";

// "monitoring" and "configuration" are the original slots, kept in both
// navigations. The rest are the navigation v2 groups (SHIELD360_NAV_V2), so an
// enterprise overlay can place items by job; CE fills none of them.
export type EnterpriseSidebarSection =
	| "monitoring"
	| "configuration"
	| "overview"
	| "discover"
	| "detect"
	| "govern"
	| "spend"
	| "developer"
	| "settings";

export function getEnterpriseSidebarItems(
	_section: EnterpriseSidebarSection,
	_iconClasses: string
): SidebarActionItem[] {
	return [];
}
