// SHIELD: the one setup page. /connect, /getting-started and
// /settings/setup-guides redirect here, keeping their query strings, and each
// opens the tab that holds what it used to show. Pure and client-safe.

export const SETUP_PATH = "/setup";

export const SETUP_TABS = {
	// SHIELD: install everything — every protection layer, its state here and how to install it. The default tab.
	everything: "everything",
	connect: "connect",
	guides: "guides",
	collector: "collector",
	logs: "logs",
	// SHIELD: browser monitoring — the Web SDK.
	browser: "browser",
	// SHIELD: everything Shield360 ships to install: CLI, collector, browser and editor extensions.
	tools: "tools",
	// SHIELD: cloud metrics — CloudWatch, Azure Monitor and Cloud Monitoring.
	cloud: "cloud",
} as const;
export type SetupTab = (typeof SETUP_TABS)[keyof typeof SETUP_TABS];

const TAB_VALUES: readonly string[] = Object.values(SETUP_TABS);

export const setupTabLink = (tab: SetupTab) => `${SETUP_PATH}?tab=${tab}`;

/** The tab a ?tab= value opens; unknown values open the first tab, Install everything. */
export function setupTab(requested: string | null | undefined): SetupTab {
	return requested && TAB_VALUES.includes(requested) ? (requested as SetupTab) : SETUP_TABS.everything;
}

type PageSearchParams = Record<string, string | string[] | undefined> | null | undefined;

/** Where an old setup page sends its visitor: every query value is kept, and a ?tab= it was given wins. */
export function setupRedirectTarget(searchParams: PageSearchParams, tab?: SetupTab): string {
	const query = new URLSearchParams();
	if (tab && searchParams?.tab === undefined) query.set("tab", tab);
	for (const [key, value] of Object.entries(searchParams || {})) {
		for (const one of Array.isArray(value) ? value : value === undefined ? [] : [value]) query.append(key, one);
	}
	const rest = query.toString();
	return rest ? `${SETUP_PATH}?${rest}` : SETUP_PATH;
}
