// SHIELD: navigation v2 — filter a hub's tabs without losing the hub.
//
// A hub is one sidebar entry whose children are tabs on its page. When the
// person may not see some tabs, those drop out; when they may not see the
// hub's own page, the first tab they may see stands in for it under the
// hub's name, so (say) an Auditor still reaches Records › Audit log. Pure.
import type { SidebarActionItem } from "@/types/sidebar";

export function filterHub(
	item: SidebarActionItem,
	keep: (item: SidebarActionItem) => boolean
): SidebarActionItem | null {
	if (!item.children?.length) return keep(item) ? item : null;
	const children = item.children.filter(keep);
	if (keep(item)) return { ...item, children };
	const [first, ...rest] = children;
	if (!first) return null;
	return {
		...first,
		text: item.text,
		icon: item.icon,
		tabText: first.text,
		settingsLink: item.settingsLink,
		children: rest,
	};
}

export function filterHubs(
	items: SidebarActionItem[],
	keep: (item: SidebarActionItem) => boolean
): SidebarActionItem[] {
	return items.flatMap((item) => {
		const kept = filterHub(item, keep);
		return kept ? [kept] : [];
	});
}
