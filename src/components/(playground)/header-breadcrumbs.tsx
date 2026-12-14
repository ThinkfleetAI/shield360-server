"use client";

/**
 * SHIELD: the breadcrumb row.
 *
 * The header's top row holds the Organisation / Project / Environment
 * switchers; the trail to the current page sits on its own row below it
 * (AGENTS.md). The trail is worked out from the path alone, so it has no
 * loading or error state of its own: a page that names itself later (a
 * fleet agent, a dashboard) replaces the title when it has one, and a path
 * with nothing to show draws no row at all rather than an empty bar.
 */

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useEffect } from "react";
import getMessage from "@/constants/messages";
import { usePageHeader } from "@/selectors/page";
import { getActiveApp } from "@/utils/active-app";
import { generatePageHeader } from "@/utils/breadcrumbs";
import { HeaderScopeSeparator } from "./header-scope-pill";
import { useNavV2 } from "./sidebar/nav-version";

type Crumb = { title: string; href?: string };

const CRUMB_LINK_CLASS =
	"block max-w-48 truncate rounded-xs text-xs font-medium text-stone-500 hover:text-stone-800 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/30 dark:text-stone-400 dark:hover:text-stone-200";
const CRUMB_GROUP_CLASS =
	"block max-w-48 truncate text-xs font-medium text-stone-500 dark:text-stone-400";
const CRUMB_CURRENT_CLASS =
	"block max-w-64 truncate text-xs font-semibold text-stone-900 dark:text-white";

export function useHeaderCrumbs(pathname: string): Crumb[] {
	const { header, setHeader } = usePageHeader();
	const navV2 = useNavV2();
	const search = useSearchParams()?.toString() || "";
	const activeApp = getActiveApp(pathname, { navV2, search });

	useEffect(() => {
		setHeader(generatePageHeader(pathname));
	}, [pathname, setHeader]);

	const crumbs: Crumb[] = activeApp ? [{ title: activeApp.title, href: activeApp.href }] : [];
	// Navigation v2: the trail starts with the sidebar group (Discover, Spend…).
	if (activeApp?.group) crumbs.unshift({ title: activeApp.group });
	// SHIELD: when the page's own trail names the app, only what comes after it
	// follows the app crumb; what came before it (Settings › Organisation for
	// Projects) would otherwise land after it, out of order.
	const appIndex = activeApp ? header.breadcrumbs.findIndex((c) => c.href === activeApp.href || c.title === activeApp.title) : -1;
	for (const crumb of appIndex >= 0 ? header.breadcrumbs.slice(appIndex + 1) : header.breadcrumbs) {
		if (activeApp && (crumb.href === activeApp.href || crumb.title === activeApp.title)) continue;
		if (activeApp?.group && crumb.title === activeApp.group) continue;
		if (crumbs.some((c) => c.href === crumb.href)) continue;
		crumbs.push({ title: crumb.title, href: crumb.href });
	}

	// The app's own page is already named by the app crumb, in the sidebar's
	// words; a second, differently worded title for the same page is noise.
	const title = header.title?.trim();
	const isAppPage = Boolean(activeApp && pathname === activeApp.href.split("?")[0]);
	if (title && !isAppPage && title !== activeApp?.title && !crumbs.some((c) => c.title === title)) {
		crumbs.push({ title });
	}
	return crumbs;
}

export default function HeaderBreadcrumbs() {
	const pathname = usePathname() || "";
	const crumbs = useHeaderCrumbs(pathname);

	if (crumbs.length === 0) return null;

	return (
		<nav
			aria-label={getMessage().HEADER_BREADCRUMB_LABEL}
			data-testid="header-breadcrumbs"
			className="shrink-0 border-b border-border-secondary bg-bg-primary px-6 py-1.5"
		>
			<ol className="flex min-w-0 flex-wrap items-center gap-x-1 gap-y-0.5">
				{crumbs.map((crumb, index) => {
					const isLast = index === crumbs.length - 1;
					return (
						<li key={`${crumb.href ?? "current"}-${index}`} className="flex min-w-0 items-center gap-x-1">
							{index > 0 ? <HeaderScopeSeparator /> : null}
							{crumb.href ? (
								<Link
									href={crumb.href}
									aria-current={isLast ? "page" : undefined}
									className={isLast ? CRUMB_CURRENT_CLASS : CRUMB_LINK_CLASS}
								>
									{crumb.title}
								</Link>
							) : !isLast ? (
								<span className={CRUMB_GROUP_CLASS}>{crumb.title}</span>
							) : (
								<span aria-current="page" className={CRUMB_CURRENT_CLASS}>
									{crumb.title}
								</span>
							)}
						</li>
					);
				})}
			</ol>
		</nav>
	);
}
