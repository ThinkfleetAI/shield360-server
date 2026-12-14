// SHIELD: Shield360 Bot Check — the page's address and its tabs. Pure, so the
// sidebar, alerts and the old Settings address can link to a tab.

export const BOT_CHECK_PATH = "/bot-check";
export const BOT_CHECK_TABS = { analytics: "analytics", sites: "sites" } as const;
export type BotCheckTab = (typeof BOT_CHECK_TABS)[keyof typeof BOT_CHECK_TABS];

/** The tab a ?tab= value opens; anything else opens the analytics. */
export const botCheckTab = (requested: string | null | undefined): BotCheckTab => (requested === BOT_CHECK_TABS.sites ? BOT_CHECK_TABS.sites : BOT_CHECK_TABS.analytics);

export const botCheckTabLink = (tab: BotCheckTab) => `${BOT_CHECK_PATH}?tab=${tab}`;
