import { compiledRuleId } from "@/lib/security/rules/compile";
import { compiledIdOf, type SecurityRule } from "@/lib/security/rules/model";
import { RASP_ATTACKS_PATH, WAF_EVENTS_PATH } from "@/lib/security/waf-rasp-links";

// SHIELD: security drill-down — one rule's hits, in each layer's own list over
// the day its hit counts cover. Edge: the events of the requests the rule
// matches (?srule=, the same condition its count uses, built server-side from
// the stored rule). RASP: the events the SDKs reported for it (custom.<id>).
// Pure and client-safe.

/** The Edge events of one rule's matches, last day. */
export const ruleEdgeEventsHref = (ruleId: string) => `${WAF_EVENTS_PATH}?${new URLSearchParams({ srule: ruleId, window: "24h" }).toString()}`;

/** The rule id RASP events report for a rules-engine rule. */
export const raspReportedRuleId = (rule: SecurityRule) => `custom.${compiledIdOf(rule) ?? compiledRuleId(rule.id)}`;

/** The RASP attacks one rule reported, last day, optionally for one app. */
export const ruleRaspEventsHref = (rule: SecurityRule, app?: string | null) =>
	`${RASP_ATTACKS_PATH}?${new URLSearchParams({ rule: raspReportedRuleId(rule), window: "24h", ...(app ? { app } : {}) }).toString()}`;
