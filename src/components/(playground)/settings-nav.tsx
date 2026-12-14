"use client";

/**
 * SHIELD: navigation v2 — Settings is one sidebar link; every settings page
 * shows this menu beside it, grouped as in constants/sidebar-v2.tsx. Pages
 * outside Settings render as before.
 */

import Link from "next/link";
import type { ReactNode } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { usePostHog } from "posthog-js/react";
import getMessage from "@/constants/messages";
import { CLIENT_EVENTS } from "@/constants/events";
import { findNavLocation } from "@/lib/navigation/nav-match";
import { cn } from "@/lib/utils";
import type { SidebarSection } from "@/types/sidebar";
import { useNavV2 } from "./sidebar/nav-version";
import { useNavItems } from "./sidebar/use-nav-items";
import ThemeToggleSwitch from "./sidebar/theme-switch";

export function SettingsMenu({ section, activeLink, className }: { section: SidebarSection; activeLink?: string; className?: string }) {
	const m = getMessage();
	const posthog = usePostHog();
	const groups = section.groups ?? [{ title: "", children: section.children ?? [] }];
	return (
		<nav aria-label={m.NAV_SETTINGS_MENU_LABEL} className={cn("flex flex-col gap-4", className)}>
			{groups
				.filter((group) => group.children.length)
				.map((group) => (
					<div key={group.title} className="flex flex-col gap-0.5">
						{group.title ? (
							<p className="px-2.5 pb-0.5 text-[11px] font-semibold uppercase tracking-wide text-stone-500 dark:text-stone-400">{group.title}</p>
						) : null}
						{group.children.map((item) => {
							const active = item.link === activeLink;
							return (
								<Link
									key={item.link || item.text}
									href={item.link || "#"}
									onClick={() => posthog?.capture(CLIENT_EVENTS.NAV_CLICKED, { link: item.link, source: "settings-menu" })}
									aria-current={active ? "page" : undefined}
									className={cn(
										"flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-[13px] font-medium transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-stone-950 dark:focus-visible:ring-stone-300",
										active
											? "bg-stone-200 text-stone-950 dark:bg-stone-800 dark:text-white"
											: "text-stone-600 hover:bg-stone-200/70 hover:text-stone-950 dark:text-stone-300 dark:hover:bg-stone-800 dark:hover:text-white",
									)}
								>
									{item.icon}
									<span className="min-w-0 truncate">{item.text}</span>
								</Link>
							);
						})}
					</div>
				))}
			<div className="flex items-center justify-between self-start px-2.5">
				<span className="text-[13px] font-medium text-stone-600 dark:text-stone-300">{m.SIDEBAR_APPEARANCE}</span>
				<ThemeToggleSwitch />
			</div>
		</nav>
	);
}

function SettingsFrame({ children }: { children: ReactNode }) {
	const pathname = usePathname() || "";
	const search = useSearchParams()?.toString() || "";
	const items = useNavItems();
	const location = findNavLocation(items, pathname, search);
	const section = location?.section;
	if (!section?.page) return <>{children}</>;
	// The landing page lists the same menu as its content.
	if (pathname === section.page) return <>{children}</>;

	return (
		<div className="flex min-h-0 flex-1">
			<aside className="hidden w-56 shrink-0 overflow-y-auto border-r border-stone-200 px-2 py-4 md:block dark:border-stone-800">
				<SettingsMenu section={section} activeLink={location?.item.link} />
			</aside>
			<div className="flex min-w-0 flex-1 flex-col overflow-hidden">{children}</div>
		</div>
	);
}

export default function SettingsNav({ children }: { children: ReactNode }) {
	return useNavV2() ? <SettingsFrame>{children}</SettingsFrame> : <>{children}</>;
}
