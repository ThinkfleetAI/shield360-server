import type { SidebarActionItem, SidebarItemProps } from "@/types/sidebar";
import { filterHubs } from "@/lib/navigation/hub-filter";

// SHIELD: product modules — drops sidebar links a person should not see at
// all (an Auditor's, outside Compliance and the platform). Everyone else sees
// a locked link with an upsell instead (sidebar NavigationLink). Pure.

export function withoutHiddenModules(items: SidebarItemProps[], hidden: (link: string) => boolean): SidebarItemProps[] {
	const keep = (item: SidebarActionItem) => !item.link || !hidden(item.link);
	// A hub keeps the tabs the person may see (lib/navigation/hub-filter.ts).
	const keepWithTabs = (list: SidebarActionItem[]) => filterHubs(list, keep);
	return items
		.filter((item) => item.type === "section" || keep(item as SidebarActionItem))
		.map((item) => {
			if (item.type !== "section") return item;
			return {
				...item,
				...(item.children ? { children: keepWithTabs(item.children) } : {}),
				...(item.groups ? { groups: item.groups.map((group) => ({ ...group, children: keepWithTabs(group.children) })) } : {}),
			};
		})
		.filter((item) => item.type !== "section" || (item.children?.length ?? 0) + (item.groups || []).reduce((n, g) => n + g.children.length, 0) > 0);
}
