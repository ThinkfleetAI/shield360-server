// SHIELD: WAF & RASP — the pages that manage the Edge firewall, Edge instances
// and runtime protection, and the links into them. Pure and client-safe.
//
// Each layer has its own pages in Security: WAF (events, rules & setup, Edge
// instances) and RASP (rules & setup, decisions). /waf-rasp is the protection
// overview of every app; its old ?tab= links redirect to the new pages
// (wafRaspTabRedirect), so bookmarks and links already sent keep working.

import { buildRuleExpression, conditionsFromLink, ruleDraftAction, type RuleDraftRequest } from "@/lib/security/rasp/rule-builder";
import { securityRulesHref } from "@/lib/security/rules/view";

export const WAF_RASP_PATH = "/waf-rasp";
export const WAF_EVENTS_PATH = "/security/waf";
// SHIELD: one rules engine — WAF and RASP rules & setup are sections of Security → Rules → Protection settings;
// their old pages redirect there (legacy-pages.ts).
export const LEGACY_WAF_RULES_PATH = "/security/waf/rules";
export const LEGACY_RASP_RULES_PATH = "/security/rasp/rules";
export const WAF_RULES_PATH = "/security/rules?tab=settings&section=waf";
export const EDGE_INSTANCES_PATH = "/security/waf/edge";
export const RASP_RULES_PATH = "/security/rules?tab=settings&section=rasp";
export const RASP_ATTACKS_PATH = "/security/rasp";
/** The firewall settings card in the Edge WAF section of Protection settings. */
export const WAF_SETTINGS_ANCHOR = "waf-settings";
export const EDGE_DOCS_URL = "https://docs.shield360.ai/latest/shield360/edge";
export const RASP_DOCS_URL = "https://docs.shield360.ai/latest/shield360/runtime-protection#turn-it-on";

export const WAF_RASP_TABS = { apps: "apps", waf: "waf", edge: "edge", rasp: "rasp" } as const;
export type WafRaspTab = (typeof WAF_RASP_TABS)[keyof typeof WAF_RASP_TABS];

const TAB_VALUES: readonly string[] = Object.values(WAF_RASP_TABS);

/** The tab a ?tab= value opens; unknown values open the apps. */
export function wafRaspTab(requested: string | null | undefined): WafRaspTab {
	return requested && TAB_VALUES.includes(requested) ? (requested as WafRaspTab) : WAF_RASP_TABS.apps;
}

const TAB_PATHS: Record<WafRaspTab, string> = {
	apps: WAF_RASP_PATH,
	waf: WAF_RULES_PATH,
	edge: EDGE_INSTANCES_PATH,
	rasp: RASP_RULES_PATH,
};

/** The page that holds what a tab of the old WAF & RASP page held. */
export const wafRaspTabLink = (tab: WafRaspTab) => TAB_PATHS[tab];

/** RASP rules & setup, opened on one app's settings. */
export const wafRaspAppLink = (app: string) => `${RASP_RULES_PATH}&app=${encodeURIComponent(app)}`;

/**
 * RASP rules & setup with a new rule asked for by an old link (?ruleRoute=,
 * ?ruleAttack=, ?ruleAction=). That page's custom rules are read-only now and
 * it passes the draft on to the Rules page; new links use raspRuleDraftLink.
 */
export const wafRaspRuleLink = (app: string, draft: { route?: string; attack?: string; action?: "block" }) => {
	const query = new URLSearchParams();
	if (draft.route) query.set("ruleRoute", draft.route);
	if (draft.attack) query.set("ruleAttack", draft.attack);
	if (draft.action) query.set("ruleAction", draft.action);
	const rest = query.toString();
	return rest ? `${wafRaspAppLink(app)}&${rest}` : wafRaspAppLink(app);
};

/**
 * SHIELD: security rules engine — a new RASP rule started from a detection
 * ("Block this", "Create a rule"): the Rules page (Security → Application
 * security → Rules), where custom rules are made now, with a draft expression
 * rule for that app, route and attack. Nothing is saved until the person
 * saves it. With nothing valid to draft from, it opens the app's rules.
 */
export function raspRuleDraftLink(app: string, draft: RuleDraftRequest): string {
	const conditions = conditionsFromLink(draft);
	return conditions.length ? securityRulesHref(app, { expression: buildRuleExpression(conditions), action: ruleDraftAction(draft.action) }) : securityRulesHref(app);
}

/**
 * Where an old /waf-rasp?tab=… address now lives, with its other parameters
 * kept; null when it is the overview itself (no tab, or the apps tab).
 */
export function wafRaspTabRedirect(search: string): string | null {
	const query = new URLSearchParams(search);
	const tab = wafRaspTab(query.get("tab"));
	if (tab === WAF_RASP_TABS.apps) return null;
	query.delete("tab");
	query.delete("view");
	const rest = query.toString();
	// SHIELD: one rules engine — the WAF and RASP pages carry a query of their own now.
	return rest ? `${TAB_PATHS[tab]}${TAB_PATHS[tab].includes("?") ? "&" : "?"}${rest}` : TAB_PATHS[tab];
}
