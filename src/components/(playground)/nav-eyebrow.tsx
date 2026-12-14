"use client";

/**
 * SHIELD: a page header's eyebrow. Since navigation v5 (2026-11-10) the
 * breadcrumb above every page names its sidebar group, so with navigation v2
 * on the eyebrow is not shown at all (the slim, Dash0-style header). With the
 * flag off there is no group breadcrumb, so the page's own eyebrow still
 * stands, as a small label before the title.
 */

import { useNavV2 } from "./sidebar/nav-version";

export default function NavEyebrow({ fallback }: { fallback: string }) {
	const navV2 = useNavV2();
	if (navV2 || !fallback) return null;
	return <span className="shrink-0 text-[11px] uppercase tracking-wide text-stone-500 dark:text-stone-400">{fallback}</span>;
}
