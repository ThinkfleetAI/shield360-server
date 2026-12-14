import type { SidebarActionItem, SidebarItemProps, SidebarSection } from "@/types/sidebar";
import type { WorkspaceId } from "@/lib/workspaces/catalog";

// SHIELD: workspaces — each workspace's menu, built from the pages the person
// may already see. A menu entry names a page by its link; its tabs are named
// too, so a hub shows only the tabs that belong in this workspace. A page the
// person cannot see (hosted-only, a plan that leaves it out, a role view) is
// simply missing from the source and drops out here as well. Pure.

export type WorkspaceMenuEntry = {
	link: string;
	/** The page's tabs in this workspace, in order. None: the page has no tabs here. */
	tabs?: readonly string[];
	/** The label in this workspace's menu, when the section already says the rest ("Events" under WAF). */
	text?: string;
};

export type WorkspaceMenuSection = Pick<SidebarSection, "title" | "icon" | "defaultCollapsed"> & {
	id: string;
	entries: readonly WorkspaceMenuEntry[];
};

export type WorkspaceMenus = Readonly<Record<WorkspaceId, readonly WorkspaceMenuSection[]>>;

/** Sections every workspace keeps as they are (Settings). */
export const SHARED_SECTION_IDS: readonly string[] = ["settings"];

const pathOf = (link: string) => link.split("?")[0];

/** Every page link in a source menu, with the item that holds it. */
export function indexLinks(items: readonly SidebarItemProps[]): Map<string, SidebarActionItem> {
	const byLink = new Map<string, SidebarActionItem>();
	const add = (item: SidebarActionItem) => {
		if (item.link && !byLink.has(item.link)) byLink.set(item.link, item);
		(item.children || []).forEach(add);
	};
	for (const item of items) {
		if (item.type === "section") {
			(item.children || []).forEach(add);
			(item.groups || []).forEach((group) => group.children.forEach(add));
		} else add(item);
	}
	return byLink;
}

/** One workspace's menu: its own sections, then the shared ones from the source. */
export function buildWorkspaceMenu(source: readonly SidebarItemProps[], sections: readonly WorkspaceMenuSection[]): SidebarItemProps[] {
	const byLink = indexLinks(source);
	const built: SidebarItemProps[] = [];
	for (const section of sections) {
		const children: SidebarActionItem[] = [];
		for (const entry of section.entries) {
			const item = byLink.get(entry.link);
			if (!item) continue;
			const tabs = (entry.tabs || [])
				.map((link) => byLink.get(link))
				.filter((tab): tab is SidebarActionItem => Boolean(tab))
				.map(({ children: _nested, ...tab }) => tab);
			const { children: _own, ...page } = item;
			const named = entry.text ? { ...page, text: entry.text } : page;
			children.push(tabs.length ? { ...named, children: tabs } : named);
		}
		if (!children.length) continue;
		built.push({
			id: section.id,
			title: section.title,
			type: "section",
			icon: section.icon,
			...(section.defaultCollapsed ? { defaultCollapsed: true } : {}),
			children,
		});
	}
	for (const item of source) {
		if (item.type === "section" && SHARED_SECTION_IDS.includes(item.id || "")) built.push(item);
	}
	return built;
}

/** Every page a workspace's menu names, its tabs included. */
export function workspacePages(sections: readonly WorkspaceMenuSection[]): string[] {
	return sections.flatMap((section) => section.entries.flatMap((entry) => [entry.link, ...(entry.tabs || [])])).map(pathOf);
}

const covers = (base: string, path: string) => path === base || path.startsWith(`${base}/`);

/**
 * The workspace a page belongs to, when exactly one menu holds it (the
 * closest match wins: /cases/review over /cases). A page in two workspaces,
 * or in none (Settings, Home), returns null: the person stays where they are.
 */
export function workspaceForPath(menus: WorkspaceMenus, pathname: string): WorkspaceId | null {
	const path = pathOf(pathname).replace(/\/+$/, "") || "/";
	let best: { length: number; ids: Set<WorkspaceId> } | null = null;
	for (const id of Object.keys(menus) as WorkspaceId[]) {
		for (const page of workspacePages(menus[id])) {
			if (!covers(page, path)) continue;
			if (!best || page.length > best.length) best = { length: page.length, ids: new Set([id]) };
			else if (page.length === best.length) best.ids.add(id);
		}
	}
	return best && best.ids.size === 1 ? [...best.ids][0] : null;
}
