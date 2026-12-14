"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import {
	ChevronDown,
	ChevronRight,
	CornerDownRight,
	Lock,
	Pin,
	PinOff,
	Layers,
	Plus,
	Search,
	X,
} from "lucide-react";
import Rex from "@/components/svg/rex";
import { Button } from "@/components/ui/button";
import {
	Command,
	CommandDialog,
	CommandEmpty,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
} from "@/components/ui/command";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
// SHIELD: navigation v2 — seven groups by job; a hub's tabs live on its page.
import { findNavLocation } from "@/lib/navigation/nav-match";
import { useNavV2 } from "./nav-version";
import { useNavItems } from "./use-nav-items";
import { usePinnedLinks, useRecentLinks } from "@/utils/hooks/useNavMemory";
import { usePostHog } from "posthog-js/react";
import { CLIENT_EVENTS } from "@/constants/events";
import getMessage from "@/constants/messages";
import { useIsNavLinkLocked, useNavLinkLockedModule } from "@/features/nav-locks";
// SHIELD: navigation v4 — what starts folded, and what is remembered per person.
import { navCollapsedKey, startsFolded } from "@/lib/navigation/nav-headings";
import { useModuleAccess } from "@/features/module-access";
import { cn } from "@/lib/utils";
import { getCurrentUserId } from "@/selectors/user";
import { useRootStore } from "@/store";
import {
	SidebarActionItem,
	SidebarItemProps,
	SidebarSection,
} from "@/types/sidebar";
import UserActions from "./user-actions";
import OtterSidebar from "./otter-sidebar";
// SHIELD: demo — pages and Rex left out of the navigation in the public demo.
import { useDemoSnapshot } from "@/components/(playground)/demo/demo-banner";
import ThemeToggleSwitch from "./theme-switch";
// SHIELD: app scope — ⌘K finds apps by name and opens their page.
import { APPS_URL, appOptions } from "@/components/(playground)/apm/app-picker";
import { useApm } from "@/components/(playground)/apm/use-apm";
import type { ServicesOverview } from "@/lib/apm/shared";
import { useSidebarLayout } from "../sidebar-layout-context";
// SHIELD: workspaces — the workspace switcher, and each workspace's own home.
import { WorkspaceSwitcher } from "../workspaces/workspace-switcher";
import { useWorkspace } from "../workspaces/workspace-context";
import { WORKSPACES } from "@/lib/workspaces/catalog";
// SHIELD: landing — no Home link: the Security command center is the main page, and Browse with no workspace opens the landing page.
import { LANDING_PATH } from "@/lib/workspaces/landing";

const isLinkActive = (pathname: string, item: SidebarActionItem, currentUrl: string) => {
	if (!item.link) return false;
	if (item.activePaths?.some((path) => pathname.startsWith(path))) return true;
	// SHIELD: a link with a query is active on its own page when every parameter it names matches,
	// in any order and whatever else the URL carries (?tab=setup&from=… still marks ?tab=setup).
	if (item.link.includes("?")) {
		const [route, query] = item.link.split("?");
		const current = new URLSearchParams(currentUrl.split("?")[1] ?? "");
		return pathname === route && Array.from(new URLSearchParams(query)).every(([key, value]) => current.get(key) === value);
	}
	// Organisation owns `/organisation` except the Projects route, which has its
	// own Settings entry (`/organisation/projects`).
	if (item.link === "/organisation") {
		return (
			pathname.startsWith("/organisation") &&
			!pathname.startsWith("/organisation/projects")
		);
	}
	if (item.link === "/organisation/projects") {
		return pathname.startsWith("/organisation/projects");
	}
	if (item.link === "/dashboards") return pathname.startsWith("/dashboards") || pathname.startsWith("/d/");
	if (item.link === "/dashboard") return pathname.startsWith("/dashboard") && !pathname.startsWith("/dashboards");
	return pathname.startsWith(item.link);
};

const flatItems = (items: SidebarItemProps[]) =>
	items.flatMap((item) => {
		if (item.type !== "section") return [item];
		const direct = item.children || [];
		const grouped = (item.groups || []).flatMap((group) => group.children);
		// SHIELD: a link's own children (Visibility ▸ People, Computers, a hub's tabs) are searchable too.
		return [...direct, ...grouped].flatMap((child) => [child, ...(child.children || [])]);
	});

/** SHIELD: navigation v2 — each link with the group it sits in, for the command palette. */
const searchEntries = (items: SidebarItemProps[]) =>
	items.flatMap((item) => {
		if (item.type !== "section") return [{ item, group: "" }];
		const direct = item.children || [];
		const grouped = (item.groups || []).flatMap((group) => group.children);
		return [...direct, ...grouped].flatMap((child) =>
			[child, ...(child.children || [])].map((entry) => ({ item: entry, group: item.title }))
		);
	});

const SECONDARY_PANEL_WIDTH = "min(20rem, calc(100vw - 4rem))";

function NavigationLink({
	item,
	active,
	onNavigate,
	compact = false,
	source = "sidebar",
}: {
	item: SidebarActionItem;
	active: boolean;
	onNavigate?: () => void;
	compact?: boolean;
	/** SHIELD: navigation v2 — which part of the navigation the click came from. */
	source?: string;
}) {
	const messages = getMessage();
	const posthog = usePostHog();
	const navigate = () => {
		posthog?.capture(CLIENT_EVENTS.NAV_CLICKED, { link: item.link, source });
		onNavigate?.();
	};
	const isLocked = useIsNavLinkLocked(item.link);
	// SHIELD: product modules — a page of a module the organisation lacks says which, as an upsell.
	const lockedModule = useNavLinkLockedModule(item.link);
	const lockLabel = lockedModule ? messages.MODULE_LOCKED_NAV(messages.MODULE_NAME(lockedModule)) : messages.NAV_FEATURE_LOCKED;
	const content = <>
		{item.icon}
		<span className={cn("min-w-0 truncate", compact && "sr-only")}>{item.text}</span>
		{isLocked && !compact ? (
			<Lock
				className="ml-auto size-3.5 shrink-0 text-amber-700 dark:text-amber-300"
				aria-label={lockLabel}
			/>
		) : null}
	</>;
	const className = cn(
		// SHIELD: Untitled UI sidebar nav item (semibold, gray active surface, brand focus outline).
		"flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-sm font-semibold transition duration-100 ease-linear focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand",
		compact && "justify-center px-2",
		active
			? "bg-stone-100 text-stone-900 dark:bg-stone-800 dark:text-white"
			: "text-stone-700 hover:bg-stone-50 hover:text-stone-900 dark:text-stone-300 dark:hover:bg-stone-900 dark:hover:text-white",
	);

	if (item.component) return item.component;
	if (item.link && !item.target) {
		return <Link href={item.link} onClick={navigate} aria-current={active ? "page" : undefined} title={lockedModule ? lockLabel : undefined} className={className}>{content}</Link>;
	}
	return (
		<a href={item.link} target={item.target} onClick={() => { item.onClick?.(); navigate(); }} aria-current={active ? "page" : undefined} className={className}>
			{content}
		</a>
	);
}

function PrimaryItem({
	item,
	pathname,
	currentUrl,
	compact,
	openSection,
	setOpenSection,
	activeLink,
}: {
	item: SidebarItemProps;
	pathname: string;
	currentUrl: string;
	compact: boolean;
	openSection: string | null;
	setOpenSection: (section: SidebarSection | null) => void;
	/** Navigation v2: the one link the URL belongs to (undefined in v1). */
	activeLink?: string | null;
}) {
	const v2 = activeLink !== undefined;
	if (item.type === "action") {
		const active = openSection ? false : v2 ? Boolean(item.link) && item.link === activeLink : isLinkActive(pathname, item, currentUrl);
		const link = <NavigationLink item={item} active={active} compact={compact} onNavigate={() => setOpenSection(null)} />;
		return compact ? <Tooltip delayDuration={100}><TooltipTrigger asChild>{link}</TooltipTrigger><TooltipContent side="right" sideOffset={8}>{item.text}</TooltipContent></Tooltip> : link;
	}

	// SHIELD: navigation v2 — a group shown as one page (Settings) is one link.
	if (v2 && item.page) {
		const pageLink: SidebarActionItem = { type: "action", text: item.title, link: item.page, icon: item.icon };
		const link = <NavigationLink item={pageLink} active={!openSection && sectionHolds(item, activeLink)} compact={compact} onNavigate={() => setOpenSection(null)} />;
		return compact ? <Tooltip delayDuration={100}><TooltipTrigger asChild>{link}</TooltipTrigger><TooltipContent side="right" sideOffset={8}>{item.title}</TooltipContent></Tooltip> : link;
	}

	// Navigation v2: the rail also marks the group holding the current page.
	const selected = openSection === item.title || (v2 && !openSection && sectionHolds(item, activeLink));
	return (
		<Tooltip delayDuration={100}>
			<TooltipTrigger asChild>
				<Button
					variant="ghost"
					aria-expanded={openSection === item.title}
					// Navigation v2: the icon-only rail button still has a name.
					aria-label={v2 && compact ? item.title : undefined}
					onClick={() => setOpenSection(openSection === item.title ? null : item)}
					className={cn(
						"h-9 w-full justify-start gap-2 rounded-md px-2.5 text-sm font-semibold",
						compact && "justify-center px-2",
						selected
							? "bg-stone-100 text-stone-900 hover:bg-stone-100 dark:bg-stone-800 dark:text-white dark:hover:bg-stone-800"
							: "text-stone-700 hover:bg-stone-50 hover:text-stone-900 dark:text-stone-300 dark:hover:bg-stone-900 dark:hover:text-white",
					)}
				>
					{compact ? (item.icon ?? <span className="text-[13px] font-bold">{item.title.slice(0, 1)}</span>) : <>{item.icon}<span>{item.title}</span><ChevronRight className="ml-auto size-4" /></>}
				</Button>
			</TooltipTrigger>
			{compact && <TooltipContent side="right" sideOffset={8}>{item.title}</TooltipContent>}
		</Tooltip>
	);
}

// SHIELD: a panel link followed by its own children, indented — without this,
// nested links such as Visibility ▸ People and Computers never render.
function PanelLink({ item, isActive, onNavigate, tabsOnPage = false }: { item: SidebarActionItem; isActive: (item: SidebarActionItem) => boolean; onNavigate: () => void; tabsOnPage?: boolean }) {
	// SHIELD: navigation v2 — a hub's children are tabs on its page, not panel rows.
	const nested = tabsOnPage ? [] : item.children || [];
	return (
		<>
			<NavigationLink item={item} active={isActive(item) && !nested.some(isActive)} onNavigate={onNavigate} />
			{nested.length > 0 ? (
				<div className="space-y-0.5 pl-4">
					{nested.map((child) => <NavigationLink key={child.text} item={child} active={isActive(child)} onNavigate={onNavigate} />)}
				</div>
			) : null}
		</>
	);
}

function SectionPanel({ section, pathname, currentUrl, onClose, activeLink }: { section: SidebarSection; pathname: string; currentUrl: string; onClose: () => void; activeLink?: string | null }) {
	const children = section.children || [];
	const groups = section.groups;
	const isActive = (path: string, item: SidebarActionItem, url: string) =>
		activeLink !== undefined ? Boolean(item.link) && item.link === activeLink : isLinkActive(path, item, url);

	return (
		<div
			className="absolute inset-y-0 left-full z-40 flex flex-col border-y border-r border-border-secondary bg-bg-primary shadow-xl"
			style={{ width: SECONDARY_PANEL_WIDTH }}
		>
			<div className="flex items-center justify-between border-b border-stone-200 px-3 py-2.5 dark:border-stone-800">
				<div className="flex items-center gap-2 text-stone-900 dark:text-white">
					{section.icon}
						<p className="text-[15px] font-semibold">{section.title}</p>
				</div>
				<Button variant="ghost" size="icon" onClick={onClose} aria-label={getMessage().SIDEBAR_CLOSE_PANEL} className="size-8 text-stone-700 hover:bg-stone-200 dark:text-stone-200 dark:hover:bg-stone-800"><X className="size-4" /></Button>
			</div>
				<div className="scrollbar-hidden overflow-y-auto p-2">
				{groups ? (
					<div className="space-y-3">
						{groups.map((group) => (
							<div key={group.title} className="space-y-0.5">
									<p className="px-2.5 pb-0.5 pt-1 text-xs font-semibold tracking-wide text-stone-500 dark:text-stone-400">{group.title}</p>
								{group.children.map((item) => <PanelLink key={item.text} item={item} isActive={(link) => isActive(pathname, link, currentUrl)} onNavigate={onClose} tabsOnPage={activeLink !== undefined} />)}
							</div>
						))}
					</div>
				) : (
					<div className="space-y-1">
						{children.map((item) => <PanelLink key={item.text} item={item} isActive={(link) => isActive(pathname, link, currentUrl)} onNavigate={onClose} tabsOnPage={activeLink !== undefined} />)}
					</div>
				)}
			</div>
			{section.title === getMessage().SIDEBAR_SETTINGS ? <div className="flex items-center justify-between border-t border-stone-200 px-3 py-2.5 dark:border-stone-800"><span className="text-[13px] font-medium text-stone-600 dark:text-stone-300">{getMessage().SIDEBAR_APPEARANCE}</span><ThemeToggleSwitch /></div> : null}
		</div>
	);
}

const sectionHolds = (section: SidebarSection, link: string | null | undefined) =>
	Boolean(link) && (section.children || []).concat((section.groups || []).flatMap((group) => group.children)).some((item) => item.link === link);

// SHIELD: navigation v4 — which headings a person folded, kept in this browser per person.
function readCollapsed(key: string | null): Record<string, boolean> {
	if (!key) return {};
	try {
		const raw = window.localStorage.getItem(key);
		const parsed = raw ? JSON.parse(raw) : null;
		return parsed && typeof parsed === "object" ? parsed : {};
	} catch {
		return {};
	}
}

function writeCollapsed(key: string | null, value: Record<string, boolean>) {
	if (!key) return;
	try {
		window.localStorage.setItem(key, JSON.stringify(value));
	} catch {
		// Private windows and blocked storage: the choice lasts this visit only.
	}
}

/**
 * SHIELD: navigation v2 — a sidebar link with a pin beside it. Pinned links
 * are listed again at the top of the sidebar.
 */
function PinnableLink({ item, active, pinned, onTogglePin, source }: { item: SidebarActionItem; active: boolean; pinned: boolean; onTogglePin: (link: string) => void; source?: string }) {
	const m = getMessage();
	if (!item.link || item.target) return <NavigationLink item={item} active={active} source={source} />;
	const label = (pinned ? m.NAV_UNPIN : m.NAV_PIN).replace("{page}", item.text);
	return (
		<div className="group/pin relative">
			<NavigationLink item={item} active={active} source={source} />
			<button
				type="button"
				aria-label={label}
				aria-pressed={pinned}
				title={label}
				onClick={() => onTogglePin(item.link as string)}
				className={cn(
					"absolute right-1.5 top-1/2 -translate-y-1/2 rounded-sm p-1 text-stone-400 transition-opacity hover:bg-stone-300/60 hover:text-stone-900 focus-visible:opacity-100 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-stone-950 dark:hover:bg-stone-700 dark:hover:text-white dark:focus-visible:ring-stone-300",
					pinned ? "opacity-100" : "opacity-0 group-hover/pin:opacity-100",
				)}
			>
				{pinned ? <PinOff className="size-3.5" /> : <Pin className="size-3.5" />}
			</button>
		</div>
	);
}

/**
 * SHIELD: navigation v4, expanded — one list under headings, as Cloudflare's
 * is: every group in place, each foldable, a choice remembered per person. A
 * hub is one row (its tabs are on the page); Settings is one link to its own
 * page, under Manage. Pinned links sit on top. Build, Govern and Spend start
 * folded, except for a role whose menu is that part alone. The collapsed rail
 * uses the fly-out panels instead (PrimaryItem).
 */
function GroupedNav({ items, activeLink, userId }: { items: SidebarItemProps[]; activeLink: string | null; userId?: string }) {
	const m = getMessage();
	const storageKey = navCollapsedKey(userId);
	const [choices, setChoices] = useState<Record<string, boolean>>({});
	useEffect(() => setChoices(readCollapsed(storageKey)), [storageKey]);
	const { pinned, toggle: togglePin, isPinned } = usePinnedLinks(userId);
	const { roleView } = useModuleAccess();
	const byLink = useMemo(() => {
		const map = new Map<string, SidebarActionItem>();
		for (const item of flatItems(items)) if (item.link) map.set(item.link, item);
		return map;
	}, [items]);
	const pinnedItems = pinned.map((link) => byLink.get(link)).filter((item): item is SidebarActionItem => Boolean(item));

	const isFolded = (section: SidebarSection) => {
		const key = section.id || section.title;
		if (key in choices) return choices[key];
		return startsFolded(section, { roleView, holdsOpenPage: sectionHolds(section, activeLink) });
	};
	const toggle = (section: SidebarSection) => {
		const key = section.id || section.title;
		const next = { ...choices, [key]: !isFolded(section) };
		setChoices(next);
		writeCollapsed(storageKey, next);
	};

	return (
		<div className="flex w-full shrink-0 flex-col gap-2">
			{pinnedItems.length ? (
				<div className="flex flex-col gap-0.5">
					<p className="px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wide text-stone-500 dark:text-stone-400">{m.NAV_PINNED}</p>
					{pinnedItems.map((item) => <PinnableLink key={item.link} item={item} active={item.link === activeLink} pinned onTogglePin={togglePin} source="pinned" />)}
				</div>
			) : null}
			{items.map((item) => {
				if (item.type === "action") {
					return <NavigationLink key={item.link || item.text} item={item} active={Boolean(item.link) && item.link === activeLink} />;
				}
				const folded = isFolded(item);
				const holdsActive = sectionHolds(item, activeLink);
				const listId = `nav-group-${item.id || item.title}`.replace(/[^a-zA-Z0-9_-]/g, "-");
				const heading = item.heading || item.title;
				const children = item.page
					? [{ type: "action" as const, text: item.title, link: item.page, icon: item.icon }]
					: (item.children || []).concat((item.groups || []).flatMap((group) => group.children));
				return (
					<div key={item.id || item.title} className="flex flex-col gap-0.5">
						<button
							type="button"
							aria-expanded={!folded}
							aria-controls={listId}
							aria-label={m.NAV_GROUP_TOGGLE.replace("{group}", heading)}
							onClick={() => toggle(item)}
							className={cn(
								"flex w-full items-center gap-2 rounded-md px-2.5 py-1 text-left text-[11px] font-semibold uppercase tracking-wide transition-colors hover:bg-stone-200/70 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-stone-950 dark:hover:bg-stone-800 dark:focus-visible:ring-stone-300",
								holdsActive ? "text-stone-900 dark:text-white" : "text-stone-500 dark:text-stone-400",
							)}
						>
							<span className="min-w-0 flex-1 truncate">{heading}</span>
							{folded ? <ChevronRight className="size-3.5 shrink-0" /> : <ChevronDown className="size-3.5 shrink-0" />}
						</button>
						{folded ? null : (
							<div id={listId} className="flex flex-col gap-0.5">
								{item.page
									? children.map((child) => <NavigationLink key={child.text} item={child} active={holdsActive} />)
									: children.map((child) => <PinnableLink key={child.link || child.text} item={child} active={Boolean(child.link) && child.link === activeLink} pinned={Boolean(child.link) && isPinned(child.link as string)} onTogglePin={togglePin} />)}
							</div>
						)}
					</div>
				);
			})}
		</div>
	);
}

/** SHIELD: navigation v2 — things to do, not just places to go, in the command palette. */
const commandActions = () => {
	const m = getMessage();
	return [
		{ text: m.NAV_ACTION_NEW_PROMPT, link: "/prompt-hub/new" },
		{ text: m.NAV_ACTION_NEW_CONTEXT, link: "/context/new" },
		{ text: m.NAV_ACTION_NEW_PLAYGROUND, link: "/openground/new" },
		{ text: m.NAV_ACTION_NEW_ALERT_RULE, link: "/alerts/rules" },
		{ text: m.NAV_ACTION_INVITE, link: "/organisation?tab=members" },
		{ text: m.NAV_ACTION_NEW_API_KEY, link: "/settings/api-keys" },
	];
};

export default function Sidebar() {
	const pathname = usePathname();
	const router = useRouter();
	const searchParams = useSearchParams();
	const { isExpanded } = useSidebarLayout();
	const [openSection, setOpenSection] = useState<SidebarSection | null>(null);
	const [commandOpen, setCommandOpen] = useState(false);
	const userId = useRootStore(getCurrentUserId);
	const currentUrl = searchParams.toString() ? `${pathname}?${searchParams.toString()}` : pathname;

	const navV2 = useNavV2();
	const inDemo = Boolean(useDemoSnapshot());
	// Read only while ⌘K is open; the demo has no telemetry of its own to list.
	const commandApps = useApm<ServicesOverview>(commandOpen && !inDemo ? APPS_URL : null);
	const items = useNavItems();
	// SHIELD: workspaces — ⌘K finds every page the person may open, in any workspace.
	const paletteItems = useNavItems({ allWorkspaces: true });
	const workspace = useWorkspace();
	const browseHome = workspace.current ? WORKSPACES[workspace.current].home : LANDING_PATH;
	const search = searchParams.toString();
	// Navigation v2 marks one entry per URL; v1 keeps its own rule (undefined).
	const location = navV2 ? findNavLocation(items, pathname, search) : null;
	const activeLink = navV2 ? location?.item.link ?? null : undefined;
	// SHIELD: navigation v2 — the tab or page opened, for the palette's Recent list.
	const visitedLink = (location?.tab ?? location?.item)?.link;
	const { recent, remember } = useRecentLinks(userId);
	useEffect(() => {
		if (visitedLink) remember(visitedLink);
	}, [visitedLink, remember]);

	const allItems = useMemo(() => flatItems(paletteItems), [paletteItems]);
	const entries = useMemo(() => searchEntries(paletteItems).filter((entry) => entry.item.link), [paletteItems]);
	const recentItems = useMemo(() => {
		const byLink = new Map(allItems.filter((item) => item.link).map((item) => [item.link as string, item]));
		return recent.filter((link) => link !== visitedLink).map((link) => byLink.get(link)).filter((item): item is SidebarActionItem => Boolean(item));
	}, [recent, allItems, visitedLink]);
	const shortcuts = useMemo(() => allItems.flatMap((item) => (item.shortcuts || []).map((shortcut) => ({ ...shortcut, page: item.text }))), [allItems]);
	const posthog = usePostHog();
	const runCommand = (link: string) => {
		posthog?.capture(CLIENT_EVENTS.NAV_CLICKED, { link, source: "command" });
		setCommandOpen(false);
	};
	const isOtterActive = pathname.startsWith("/chat");
	const m = getMessage();

	useEffect(() => {
		const onKeyDown = (event: KeyboardEvent) => {
			if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
				event.preventDefault();
				setCommandOpen(true);
			}
			if (event.key === "Escape") setOpenSection(null);
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, []);

	return (
		<aside aria-label={m.SIDEBAR_MAIN_NAVIGATION} className="relative flex h-full min-h-0 w-full flex-col bg-bg-primary">
			{openSection && (
				<button
					aria-label={m.SIDEBAR_CLOSE_PANEL}
					className={cn(
						"fixed inset-y-0 right-0 z-30 cursor-default bg-black/20 dark:bg-stone-900/40",
						isExpanded ? "left-64" : "left-16"
					)}
					onClick={() => setOpenSection(null)}
				/>
			)}
			<div data-state={isExpanded ? "open" : "closed"} className="relative z-40 flex h-full min-h-0 flex-col">
				<div className="px-2 pb-3 pt-3">
					<WorkspaceSwitcher compact={!isExpanded} />
					<Button variant="outline" onClick={() => setCommandOpen(true)} className={cn("h-9 w-full justify-start gap-2 border-stone-200 bg-transparent px-2.5 text-[13px] text-stone-500 shadow-none hover:bg-stone-200/60 dark:border-stone-800 dark:hover:bg-stone-800/60", !isExpanded && "justify-center px-2")} aria-label={m.SIDEBAR_SEARCH_LABEL}>
						<Search className="size-4 shrink-0" />
						<span className={cn("flex-1 text-left", !isExpanded && "hidden")}>{m.SIDEBAR_SEARCH_DATA}</span>
						<kbd className={cn("rounded-sm border border-stone-200 px-1 py-0.5 text-[10px] dark:border-stone-700", !isExpanded && "hidden")}>⌘K</kbd>
					</Button>
				</div>

				{isExpanded && (
					<div className={cn("mx-2 grid gap-1 rounded-lg border border-stone-200 bg-stone-100 p-1 dark:border-stone-800 dark:bg-stone-900", inDemo ? "grid-cols-1" : "grid-cols-2")}>
						<Button variant="ghost" className={cn("h-8 rounded-md px-2 text-[13px] text-stone-600 hover:bg-white/70 hover:text-stone-950 dark:text-stone-300 dark:hover:bg-stone-800/70 dark:hover:text-white", !openSection && !pathname.startsWith("/chat") && "bg-white text-stone-950 shadow-xs dark:bg-stone-800 dark:text-white")} onClick={() => { setOpenSection(null); router.push(browseHome); }} aria-label={m.SIDEBAR_BROWSE}>
							<span>{m.SIDEBAR_BROWSE}</span>
						</Button>
						{/* SHIELD: demo — Rex is turned off in the demo, so it has no entry point. */}
						{inDemo ? null : <Link href="/chat" className={cn("flex h-8 items-center justify-center gap-1.5 rounded-md px-2 text-[13px] font-medium text-stone-600 hover:bg-white/70 hover:text-stone-950 dark:text-stone-300 dark:hover:bg-stone-800/70 dark:hover:text-white focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-stone-950 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-stone-300 dark:focus-visible:ring-offset-stone-950", !openSection && isOtterActive && "bg-white text-stone-950 shadow-xs dark:bg-stone-800 dark:text-white")}><Rex className="size-4 shrink-0" />{m.SIDEBAR_REX}</Link>}
					</div>
				)}

				{isOtterActive && isExpanded && !inDemo ? <div className="min-h-0 grow"><OtterSidebar /></div> : <nav className="scrollbar-hidden flex grow flex-col gap-1 overflow-y-auto px-2 py-2" aria-label={m.SIDEBAR_PRODUCT_NAVIGATION}>
					{navV2 && isExpanded ? <GroupedNav items={items} activeLink={activeLink ?? null} userId={userId} /> : <div className="flex flex-col w-full shrink-0">
						{items.map((item) => <PrimaryItem key={item.type === "section" ? item.title : item.text} item={item} pathname={pathname} currentUrl={currentUrl} compact={!isExpanded} openSection={openSection?.title || null} setOpenSection={setOpenSection} activeLink={activeLink} />)}
					</div>}
				</nav>}
				<div className="border-t border-stone-200 p-2 dark:border-stone-800"><UserActions /></div>
			</div>
			{openSection && <SectionPanel section={openSection} pathname={pathname} currentUrl={currentUrl} onClose={() => setOpenSection(null)} activeLink={activeLink} />}

			<CommandDialog open={commandOpen} onOpenChange={setCommandOpen}>
				<CommandInput placeholder={m.SIDEBAR_COMMAND_PLACEHOLDER} />
				<CommandList>
					<CommandEmpty>{m.SIDEBAR_COMMAND_EMPTY}</CommandEmpty>
					{recentItems.length ? (
						<CommandGroup heading={m.NAV_COMMAND_RECENT}>
							{recentItems.map((item) => <CommandItem key={`recent-${item.link}`} value={`recent ${item.text}`} onSelect={() => runCommand(item.link as string)} asChild><Link href={item.link || "#"} className="gap-3">{item.icon}<span>{item.text}</span></Link></CommandItem>)}
						</CommandGroup>
					) : null}
					{commandApps.data?.services.length ? (
						<CommandGroup heading={m.NAV_COMMAND_APPS}>
							{appOptions(commandApps.data.services).map((app) => <CommandItem key={`app-${app.service}`} value={`app ${app.service} ${app.environment}`} onSelect={() => runCommand(`/agents/${app.agentKey}`)} asChild><Link href={`/agents/${app.agentKey}?tab=performance`} className="gap-3"><Layers className="size-4" /><span>{app.service}</span><span className="ml-auto text-xs text-stone-500 dark:text-stone-400">{app.environment}</span></Link></CommandItem>)}
						</CommandGroup>
					) : null}
					<CommandGroup heading={m.SIDEBAR_COMMAND_GROUP}>
						{entries.map(({ item, group }) => <CommandItem key={item.link} value={`${item.text} ${group}`} onSelect={() => runCommand(item.link as string)} asChild><Link href={item.link || "#"} className="gap-3">{item.icon}<span>{item.text}</span>{group ? <span className="ml-auto text-xs text-stone-500 dark:text-stone-400">{group}</span> : null}</Link></CommandItem>)}
					</CommandGroup>
					{shortcuts.length ? (
						<CommandGroup heading={m.NAV_COMMAND_SHORTCUTS}>
							{shortcuts.map((shortcut) => <CommandItem key={shortcut.link} value={`${shortcut.text} ${shortcut.page}`} onSelect={() => runCommand(shortcut.link)} asChild><Link href={shortcut.link} className="gap-3"><CornerDownRight className="size-4" /><span>{shortcut.text}</span><span className="ml-auto text-xs text-stone-500 dark:text-stone-400">{shortcut.page}</span></Link></CommandItem>)}
						</CommandGroup>
					) : null}
					{navV2 && !inDemo ? (
						<CommandGroup heading={m.NAV_COMMAND_ACTIONS}>
							{commandActions().map((action) => <CommandItem key={action.text} value={action.text} onSelect={() => runCommand(action.link)} asChild><Link href={action.link} className="gap-3"><Plus className="size-4" /><span>{action.text}</span></Link></CommandItem>)}
						</CommandGroup>
					) : null}
				</CommandList>
			</CommandDialog>
		</aside>
	);
}
