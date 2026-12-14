import getMessage from "@/constants/messages";
import { SIDEBAR_ITEMS } from "@/constants/sidebar";
// SHIELD: navigation v2 — the seven-group sidebar, behind SHIELD360_NAV_V2.
import { SIDEBAR_ITEMS_V2 } from "@/constants/sidebar-v2";
import { findNavLocation } from "@/lib/navigation/nav-match";
import { SidebarActionItem, SidebarItemProps } from "@/types/sidebar";

export type ActiveApp = {
	title: string;
	href: string;
	/** Navigation v2 only: the sidebar group the page sits in. */
	group?: string;
};

function flattenSidebarActions(items: SidebarItemProps[]): SidebarActionItem[] {
	return items.flatMap((item) => {
		if (item.type !== "section") return [item];
		const direct = item.children ?? [];
		const grouped = (item.groups ?? []).flatMap((group) => group.children);
		return [...direct, ...grouped];
	});
}

function matchesAppPath(pathname: string, link: string): boolean {
	if (link === "/dashboards") {
		return pathname.startsWith("/dashboards") || pathname.startsWith("/d/");
	}

	return pathname === link || pathname.startsWith(`${link}/`);
}

// SHIELD: the header uses the sidebar's label, so a page has one name.
function resolveApp(link: string, sidebarText: string): ActiveApp {
	return {
		title: sidebarText,
		href: link,
	};
}

export function getActiveApp(
	pathname: string,
	options: { navV2?: boolean; search?: string } = {}
): ActiveApp | null {
	if (pathname.startsWith("/onboarding")) {
		return null;
	}

	if (options.navV2 && !pathname.startsWith("/chat")) {
		// SHIELD: with the query, as the sidebar matches: /costs?tab=budgets is Budgets, not Overview.
		const location = findNavLocation(SIDEBAR_ITEMS_V2, pathname, options.search || "");
		// On a hub's tab, the header names the tab: the page actually open.
		const page = location?.tab ?? location?.item;
		if (!location || !page?.link) return null;
		return {
			...resolveApp(page.link, page.text),
			...(location.section ? { group: location.section.title } : {}),
		};
	}

	if (pathname.startsWith("/coding-agents")) {
		// SHIELD: a coding-agent page with its own sidebar entry (GitHub Copilot) names itself.
		const own = flattenSidebarActions(SIDEBAR_ITEMS).find(
			(item) => item.link?.startsWith("/coding-agents/") && matchesAppPath(pathname, item.link)
		);
		if (own?.link) return resolveApp(own.link, own.text);
		const agents = flattenSidebarActions(SIDEBAR_ITEMS).find(
			(item) => item.link === "/agents"
		);
		return agents?.link
			? resolveApp(agents.link, agents.text)
			: { title: getMessage().SIDEBAR_AGENTS, href: "/agents" };
	}

	if (pathname.startsWith("/chat")) {
		return { title: getMessage().CHAT_TITLE, href: "/chat" };
	}

	const actions = flattenSidebarActions(SIDEBAR_ITEMS)
		.filter((item) => item.link && !item.target)
		.sort((a, b) => (b.link?.length || 0) - (a.link?.length || 0));

	const match = actions.find(
		(item) => item.link && matchesAppPath(pathname, item.link)
	);

	if (!match?.link) {
		return null;
	}

	return resolveApp(match.link, match.text);
}
