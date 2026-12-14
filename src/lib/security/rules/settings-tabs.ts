// SHIELD: Protection settings sub-tabs — the RASP, Honeypots and "Defend,
// defaults and network" sections of Security → Rules → Protection settings are
// split into tabs, as the Edge WAF section is (waf-tabs.ts). Each section keeps
// its tab in ?<section>Tab= (absent: the section's default tab). Pure and client-safe.

import { WAF_TAB_PARAM } from "./waf-tabs";

// SHIELD: behavior profiles — the chosen app's behavior profile (?raspTab=behavior).
export const RASP_SETTINGS_TABS = ["overview", "app", "behavior", "defaults", "rules"] as const;
export type RaspSettingsTab = (typeof RASP_SETTINGS_TABS)[number];

export const HONEYPOT_SETTINGS_TABS = ["activity", "traps", "settings"] as const;
export type HoneypotSettingsTab = (typeof HONEYPOT_SETTINGS_TABS)[number];

export const LAYERS_SETTINGS_TABS = ["defend", "waf", "rasp", "network"] as const;
export type LayersSettingsTab = (typeof LAYERS_SETTINGS_TABS)[number];

/** The sections with sub-tabs of their own (besides the Edge WAF section, waf-tabs.ts). */
export type TabbedSection = "rasp" | "honeypots" | "layers";
export type SectionTabs = { rasp: RaspSettingsTab; honeypots: HoneypotSettingsTab; layers: LayersSettingsTab };

export const SECTION_TAB_PARAMS: Record<TabbedSection, string> = { rasp: "raspTab", honeypots: "honeypotsTab", layers: "layersTab" };

/** Every section's tab parameter, the Edge WAF one included: all dropped when another section or page tab opens. */
export const ALL_SECTION_TAB_PARAMS: readonly string[] = [WAF_TAB_PARAM, ...Object.values(SECTION_TAB_PARAMS)];

/** What a RASP link carries besides the tab: the app (?app=) and a rule a detection started (?ruleRoute=, ?ruleAttack=). */
export type RaspTabContext = { app: string | null; draft: boolean };

const TABS: { [S in TabbedSection]: readonly SectionTabs[S][] } = { rasp: RASP_SETTINGS_TABS, honeypots: HONEYPOT_SETTINGS_TABS, layers: LAYERS_SETTINGS_TABS };

/**
 * The tab a section opens on without ?<section>Tab=. RASP keeps the links it
 * already had working: a rule a detection started opens Custom rules (where
 * the draft note is), an app opens App settings, nothing opens Overview.
 */
export function defaultSectionTab<S extends TabbedSection>(section: S, ctx: RaspTabContext = { app: null, draft: false }): SectionTabs[S] {
	if (section === "rasp") return (ctx.draft ? "rules" : ctx.app ? "app" : "overview") as SectionTabs[S];
	return TABS[section][0];
}

/** The tab ?<section>Tab= names, or the section's default when it names none it has. */
export function sectionTabOf<S extends TabbedSection>(section: S, raw: string | null | undefined, ctx?: RaspTabContext): SectionTabs[S] {
	return (TABS[section] as readonly string[]).includes(raw ?? "") ? (raw as SectionTabs[S]) : defaultSectionTab(section, ctx);
}
