// SHIELD: investigation template — next steps. Each one opens an action that
// exists in Shield360 today, at the page that does it (with a draft
// prefilled where that page takes one), or names an existing control the
// detail page renders in place. Nothing here is saved or run: the page the
// step opens decides, and its own route checks the permission.
//
// Pure and client-safe.

import getMessage from "@/constants/messages";
import { agentAuthorizationHref } from "@/lib/platform/agent-authorization/types";
import { caseHref } from "@/lib/platform/cases/types";
import { actorInvestigationHref } from "@/lib/security/drill/record-links";
import { behaviorProfileHref } from "@/lib/security/rasp/behavior";
import { canonicalCidr, emptyTarget, type SecurityRule } from "@/lib/security/rules/model";
import { vulnerabilitiesHref } from "@/lib/security/vulnerabilities/links";
import { draftRuleHref } from "@/lib/security/waf-tuning/draft";
import { raspRuleDraftLink, WAF_RULES_PATH, wafRaspAppLink } from "@/lib/security/waf-rasp-links";
import { appSecurityHref } from "@/lib/application-security/shared";
import { MANAGED_FINDING_DETAIL_PATH } from "./shared";
import type { NextStep } from "./template";

const label = (key: NextStep["key"]) => getMessage().INVT_STEP_LABELS[key];

/** A saved detection rule's page (Security → Rules → Detection rules). */
export const detectionRuleHref = (ruleId: string) => `/rule-engine/detections/${encodeURIComponent(ruleId)}`;

export const ALERT_RULES_PATH = "/alerts/rules";
export const ALERT_MAINTENANCE_PATH = "/alerts/maintenance";
export const ALERT_ON_CALL_PATH = "/alerts/on-call";
export const ALERT_ROUTING_PATH = "/alerts/routing";
export const REVIEW_QUEUE_PATH = "/cases/review";

const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}(\/(3[0-2]|[12]?\d))?$/;
const IPV6 = /^[0-9a-fA-F:]{2,39}(\/(12[0-8]|1[01]\d|\d?\d))?$/;
/** An address or network a block rule can name; anything else (a hostname, "client", a pseudonym) is not offered. */
export const isBlockableAddress = (v: unknown): v is string => typeof v === "string" && (IPV4.test(v) || (v.includes(":") && IPV6.test(v)));

/**
 * A draft rules-engine rule blocking one address or network at Edge, for
 * every app (or one). The Rules page opens it in the editor; nothing is
 * saved until a person who may manage policies saves it.
 */
export function blockAddressRule(address: string, app?: string | null): SecurityRule {
	const m = getMessage();
	const cidr = canonicalCidr(address);
	return {
		id: `inv-block-${cidr.replace(/[^a-z0-9]/gi, "-").toLowerCase()}`.slice(0, 32).replace(/-+$/, ""),
		name: m.INVT_BLOCK_RULE_NAME(cidr).slice(0, 120),
		enabled: true,
		threat: { kind: "any_request" },
		source: { kind: "cidr", cidrs: [cidr] },
		target: { ...emptyTarget(), apps: app ? [app] : [] },
		action: { type: "block" },
		enforcedAt: "edge",
		note: m.INVT_BLOCK_RULE_NOTE.slice(0, 200),
		changedAt: null,
		changedByUserId: null,
	};
}

// ---------------------------------------------------------------- if this was expected

export const silenceAlertStep = (): NextStep => ({ key: "silence_alert", label: label("silence_alert"), detail: getMessage().INVT_STEP_DETAIL_SILENCE, inline: { kind: "alert_silence" } });
export const tuneAlertRuleStep = (): NextStep => ({ key: "tune_alert_rule", label: label("tune_alert_rule"), href: ALERT_RULES_PATH });
export const maintenanceWindowStep = (): NextStep => ({ key: "maintenance_window", label: label("maintenance_window"), detail: getMessage().INVT_STEP_DETAIL_MAINTENANCE, href: ALERT_MAINTENANCE_PATH });
export const tuneDetectionRuleStep = (ruleId: string): NextStep => ({ key: "tune_detection_rule", label: label("tune_detection_rule"), href: detectionRuleHref(ruleId) });
export const dismissCaseStep = (caseId: string): NextStep => ({ key: "dismiss_case", label: label("dismiss_case"), detail: getMessage().INVT_STEP_DETAIL_DISMISS_CASE, href: caseHref(caseId) });
export const reviewTuningStep = (): NextStep => ({ key: "review_tuning", label: label("review_tuning"), href: REVIEW_QUEUE_PATH });
export const tuneRaspStep = (app: string): NextStep => ({ key: "tune_rasp", label: label("tune_rasp"), detail: getMessage().INVT_STEP_DETAIL_TUNE_RASP, href: wafRaspAppLink(app) });
export const approveBehaviorStep = (app: string): NextStep => ({ key: "approve_behavior", label: label("approve_behavior"), href: behaviorProfileHref(app) });
export const wafExclusionStep = (): NextStep => ({ key: "waf_exclusion", label: label("waf_exclusion"), detail: getMessage().INVT_STEP_DETAIL_WAF_EXCLUSION, href: WAF_RULES_PATH });
export const aiSecuritySettingsStep = (app: string): NextStep => ({ key: "ai_security_settings", label: label("ai_security_settings"), href: appSecurityHref(app) });
export const resolveIncidentStep = (href: string): NextStep => ({ key: "resolve_incident", label: label("resolve_incident"), detail: getMessage().INVT_STEP_DETAIL_RESOLVE_INCIDENT, href });
export const acknowledgeFindingStep = (href: string): NextStep => ({ key: "acknowledge_finding", label: label("acknowledge_finding"), detail: getMessage().INVT_STEP_DETAIL_ACK_FINDING, href });

// ---------------------------------------------------------------- if not expected

/** Block the address: the existing block control in place, and a draft rule in the rules engine. */
export function blockAddressSteps(address: string, app?: string | null): NextStep[] {
	if (!isBlockableAddress(address)) return [];
	return [
		{ key: "block_ip", label: label("block_ip"), detail: getMessage().INVT_STEP_DETAIL_BLOCK_IP(address), inline: { kind: "block_address", address } },
		{ key: "block_rule", label: label("block_rule"), detail: getMessage().INVT_STEP_DETAIL_BLOCK_RULE, href: draftRuleHref(blockAddressRule(address, app)) },
	];
}

/** A RASP rule drafted from the event (block this attack on this route). */
export const raspBlockRuleStep = (app: string, draft: { route?: string; attack?: string }): NextStep => ({
	key: "block_rule",
	label: getMessage().INVT_STEP_RASP_BLOCK_RULE,
	detail: getMessage().INVT_STEP_DETAIL_RASP_BLOCK_RULE,
	href: raspRuleDraftLink(app, { ...draft, action: "block" }),
});

export function investigateActorStep(kind: "ip" | "network" | "agent", value: string): NextStep | null {
	if (!value || value.length > 200) return null;
	return { key: "investigate_actor", label: label("investigate_actor"), detail: getMessage().INVT_STEP_DETAIL_INVESTIGATE(value), href: actorInvestigationHref(kind, value) };
}

export const investigateCaseStep = (caseId: string): NextStep => ({ key: "investigate_case", label: label("investigate_case"), href: `/security/investigate?case=${encodeURIComponent(caseId)}` });
export const revokeAgentStep = (agentId?: string | null): NextStep => ({ key: "revoke_agent", label: label("revoke_agent"), detail: getMessage().INVT_STEP_DETAIL_REVOKE_AGENT, href: agentAuthorizationHref(agentId ?? undefined) });
export const protectCveStep = (cve?: string | null): NextStep => ({ key: "protect_cve", label: label("protect_cve"), detail: cve ? getMessage().INVT_STEP_DETAIL_PROTECT_CVE(cve) : undefined, href: vulnerabilitiesHref("dependencies") });
export const escalateCaseStep = (caseId: string): NextStep => ({ key: "escalate_case", label: label("escalate_case"), detail: getMessage().INVT_STEP_DETAIL_ESCALATE_CASE, href: caseHref(caseId) });
export const approveActionStep = (actionId: string, what: string): NextStep => ({
	key: "approve_action",
	label: label("approve_action"),
	detail: what,
	// The managed findings list opens the action highlighted, with Approve and Decline (provider-findings.tsx ?action=).
	href: `${MANAGED_FINDING_DETAIL_PATH}?action=${encodeURIComponent(actionId)}`,
});
export const onCallStep = (): NextStep => ({ key: "on_call", label: label("on_call"), href: ALERT_ON_CALL_PATH });
export const openSourceStep = (href: string | null): NextStep | null => (href ? { key: "open_source", label: label("open_source"), href } : null);
export const openRelatedStep = (text: string, href: string): NextStep => ({ key: "open_related", label: text, href });
