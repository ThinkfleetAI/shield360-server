// SHIELD: navigation v2 — which sidebar entry a URL belongs to.
//
// One answer per URL: the most specific entry wins, so /costs?tab=budgets
// lights Budgets and not Spend › Overview, and /visibility/person lights
// People and not Shadow AI. The sidebar, the breadcrumbs and the page
// eyebrows all ask this, so they agree on where a page lives.
import type { SidebarActionItem, SidebarItemProps, SidebarSection } from "@/types/sidebar";

export type NavLocation = {
	/** The sidebar entry; for a hub's tab, the hub. */
	item: SidebarActionItem;
	/** The group the entry sits in; absent for top-level links. */
	section?: SidebarSection;
	/** SHIELD: navigation v2 — the hub tab the URL is on (absent outside hubs). */
	tab?: SidebarActionItem;
};

/** SHIELD: navigation v2 — a hub's tabs: the hub itself first, then its children. */
export function hubTabs(item: SidebarActionItem): SidebarActionItem[] {
	return item.children?.length ? [item, ...item.children] : [];
}

/** Pages that belong to another entry without sharing its path. */
const ALIASES: [prefix: string, target: string][] = [
	// A coding agent's user detail is part of Applications & agents.
	["/coding-agents", "/agents"],
	// A saved dashboard is part of Dashboards.
	["/d/", "/dashboards/"],
	// SHIELD: unified explore — one span's, log's, exception's or metric's page is part of Explore.
	["/telemetry/exceptions/", "/explore/exceptions/"],
	["/telemetry/metrics/", "/explore/metrics/"],
	["/telemetry/traces/", "/explore/"],
	["/telemetry/logs/", "/explore/"],
];

function canonicalPath(pathname: string): string {
	for (const [prefix, target] of ALIASES) {
		if (pathname.startsWith(prefix)) return target + pathname.slice(prefix.length);
	}
	return pathname;
}

const underPath = (pathname: string, base: string) =>
	pathname === base || pathname.startsWith(base.endsWith("/") ? base : `${base}/`);

/**
 * How well an entry matches the URL; 0 is no match, higher is more specific.
 * A link with a query (a tab of a page) beats the page's own link.
 */
export function navMatchScore(item: SidebarActionItem, pathname: string, search = ""): number {
	if (!item.link || item.target) return 0;
	const path = canonicalPath(pathname);
	const [linkPath, linkQuery] = item.link.split("?");
	let score = 0;
	// SHIELD: an aliased page with its own entry (/coding-agents/copilot) matches that entry, not the alias target.
	if (underPath(path, linkPath) || underPath(pathname, linkPath)) score = linkPath.length;
	for (const extra of item.activePaths ?? []) {
		if (path.startsWith(extra)) score = Math.max(score, extra.length);
	}
	if (!score) return 0;
	if (linkQuery) {
		if (path !== linkPath) return 0;
		const want = new URLSearchParams(linkQuery);
		const have = new URLSearchParams(search.replace(/^\?/, ""));
		for (const [key, value] of Array.from(want.entries())) {
			if (have.get(key) !== value) return 0;
		}
		score += 1000;
	}
	return score;
}

export function navLocations(items: SidebarItemProps[]): NavLocation[] {
	return items.flatMap((entry): NavLocation[] => {
		if (entry.type !== "section") return [{ item: entry }];
		const direct = entry.children ?? [];
		const grouped = (entry.groups ?? []).flatMap((group) => group.children);
		return [...direct, ...grouped].flatMap((item) => {
			// A hub's tabs are found as the hub, on that tab.
			const tabs = hubTabs(item);
			if (!tabs.length) return [{ item, section: entry }];
			return tabs.map((tab) => ({ item, section: entry, tab }));
		});
	});
}

export function findNavLocation(
	items: SidebarItemProps[],
	pathname: string,
	search = ""
): NavLocation | null {
	let best: NavLocation | null = null;
	let bestScore = 0;
	for (const location of navLocations(items)) {
		const score = navMatchScore(location.tab ?? location.item, pathname, search);
		if (score > bestScore) {
			best = location;
			bestScore = score;
		}
	}
	if (best) return best;
	// A group shown as one page (Settings) owns that page's own URL too.
	for (const entry of items) {
		if (entry.type === "section" && entry.page && canonicalPath(pathname) === entry.page) {
			return { item: { type: "action", text: entry.title, link: entry.page, icon: entry.icon }, section: entry };
		}
	}
	return null;
}
