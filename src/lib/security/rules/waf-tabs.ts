// SHIELD: Edge WAF sub-tabs — Security → Rules → Protection settings → Edge WAF
// is split into tabs, kept in ?wafTab= (absent: Overview). Pure and client-safe.

export const WAF_SETTINGS_TABS = ["overview", "defaults", "routes", "agents", "packs", "bots", "threats"] as const;
export type WafSettingsTab = (typeof WAF_SETTINGS_TABS)[number];

export const WAF_TAB_PARAM = "wafTab";

export const wafSettingsTabOf = (raw: string | null | undefined): WafSettingsTab =>
	(WAF_SETTINGS_TABS as readonly string[]).includes(raw ?? "") ? (raw as WafSettingsTab) : "overview";
