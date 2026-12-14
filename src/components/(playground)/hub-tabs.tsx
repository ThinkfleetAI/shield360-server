"use client";

/**
 * SHIELD: navigation v2 — the tabs of a hub. A hub is one sidebar link whose
 * related pages (its children in constants/sidebar-v2.tsx) are tabs here,
 * above the page, so the sidebar stays short and the pages stay at their
 * URLs. A hub with a settings page shows a gear that opens it.
 */

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { Settings2 } from "lucide-react";
import { usePostHog } from "posthog-js/react";
import getMessage from "@/constants/messages";
import { CLIENT_EVENTS } from "@/constants/events";
import { findNavLocation, hubTabs } from "@/lib/navigation/nav-match";
import { cn } from "@/lib/utils";
import { useNavV2 } from "./sidebar/nav-version";
import { useNavItems } from "./sidebar/use-nav-items";

function HubTabBar() {
	const m = getMessage();
	const pathname = usePathname() || "";
	const search = useSearchParams()?.toString() || "";
	const items = useNavItems();
	const posthog = usePostHog();
	const location = findNavLocation(items, pathname, search);
	if (!location) return null;
	const hub = location.item;
	const tabs = hubTabs(hub);
	const settingsLink = hub.settingsLink;
	if (tabs.length < 2 && !settingsLink) return null;
	const track = (link: string, source: string) => posthog?.capture(CLIENT_EVENTS.NAV_CLICKED, { link, source });

	return (
		<nav
			aria-label={m.NAV_HUB_TABS_LABEL.replace("{hub}", hub.text)}
			className="flex shrink-0 items-center gap-1 border-b border-border-secondary bg-bg-primary px-4"
		>
			<div className="scrollbar-hidden flex min-w-0 flex-1 items-center gap-3 overflow-x-auto">
				{tabs.length > 1
					? tabs.map((tab) => {
						const active = tab.link === location.tab?.link;
						const label = tab === hub ? hub.tabText ?? hub.text : tab.text;
						return (
							<Link
								key={tab.link}
								href={tab.link || "#"}
								onClick={() => track(tab.link || "", "hub-tab")}
								aria-current={active ? "page" : undefined}
								className={cn(
									// SHIELD: Untitled UI "underline" tabs: brand underline and text on the active tab.
									"-mb-px shrink-0 whitespace-nowrap border-b-2 px-1 py-2.5 text-sm font-semibold transition duration-100 ease-linear focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand",
									active
										? "border-fg-brand-primary_alt text-text-brand-secondary"
										: "border-transparent text-text-quaternary hover:border-border-primary hover:text-text-secondary",
								)}
							>
								{label}
							</Link>
						);
					})
					: null}
			</div>
			{settingsLink ? (
				<Link
					href={settingsLink}
					onClick={() => track(settingsLink, "hub-settings")}
					aria-label={m.NAV_HUB_SETTINGS.replace("{hub}", hub.text)}
					title={m.NAV_HUB_SETTINGS.replace("{hub}", hub.text)}
					className="my-1.5 shrink-0 rounded-md p-1.5 text-fg-quaternary transition-colors hover:bg-bg-primary_hover hover:text-fg-quaternary_hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
				>
					<Settings2 className="size-4" />
				</Link>
			) : null}
		</nav>
	);
}

export default function HubTabs() {
	// The pathname is read only with the flag on, so v1 renders exactly as before.
	return useNavV2() ? <HubTabBar /> : null;
}
