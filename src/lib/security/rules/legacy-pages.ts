import { SECURITY_RULES_PATH, settingsHref, threatIntelSectionOf } from "./view";
import { legacyDetectionRedirect } from "@/lib/detections/links";

// SHIELD: one rules engine — where the old WAF and RASP "Rules & setup" pages
// lead now: the Protection settings tab of Security → Rules (its Edge WAF or
// RASP section), with their query kept. An address that drafts a rule
// (?draftExpr=, from a detection) opens the Rules tab with that draft, so a
// detection's "Create a rule" still ends in the editor. Pure.

type Search = Record<string, string | string[] | undefined>;

const entries = (search: Search) => Object.entries(search || {}).flatMap(([k, v]) => (Array.isArray(v) ? v : v === undefined ? [] : [v]).map((one) => [k, one] as const));

export function legacyRulesPageRedirect(kind: "waf" | "rasp", search: Search): string {
	const pairs = entries(search).filter(([k]) => k !== "tab" && k !== "section");
	if (pairs.some(([k]) => k === "draftExpr")) {
		const q = new URLSearchParams();
		for (const [k, v] of pairs) q.append(k, v);
		return `${SECURITY_RULES_PATH}?${q.toString()}`;
	}
	const base = settingsHref(kind);
	const q = new URLSearchParams(base.split("?")[1]);
	for (const [k, v] of pairs) q.append(k, v);
	return `${SECURITY_RULES_PATH}?${q.toString()}`;
}

// SHIELD: security consolidation — the pages folded into the one Rules screen
// as tabs (view.ts FOLDED_RULES_TABS): Detection rules (was /rule-engine), AI
// usage policy (was /compliance/policies) and OpenShell (was
// /compliance/openshell). Each old address opens its tab with its query kept.
// The old Policies page's ?tab= picked a section (now the hash, as its own
// redirect did) or Violations (the one Detections list); its other values
// (?suggestion=&option=, an AI analyst suggestion) ride along, so a suggestion
// link still fills the policy in.


const POLICY_SECTIONS_OF_TAB: Record<string, string> = { "sensitive-data": "sensitive-data", "ai-tools": "ai-tools", "coding-agents": "coding-agents", policies: "sequence-policies" };

export function foldedRulesRedirect(tab: "detection" | "policy" | "openshell", search: Search): string {
	const pairs = entries(search).filter(([k]) => k !== "tab");
	const oldTab = tab === "policy" ? entries(search).find(([k]) => k === "tab")?.[1] ?? "" : "";
	if (tab === "policy" && (oldTab === "violations" || pairs.some(([k]) => k === "violation"))) {
		// SHIELD: security consolidation — Violations is a source of the one Detections list.
		const rest: Record<string, string[]> = {};
		for (const [k, v] of pairs) (rest[k] ??= []).push(v);
		return legacyDetectionRedirect("violations", rest);
	}
	const q = new URLSearchParams({ tab });
	for (const [k, v] of pairs) q.append(k, v);
	const section = POLICY_SECTIONS_OF_TAB[oldTab];
	return `${SECURITY_RULES_PATH}?${q.toString()}${section ? `#${section}` : ""}`;
}

// SHIELD: threat intel in Rules — /security/threat-intel is the Threat intel
// tab of Security → Rules now. Its query rides along; the old page's ?tab=
// (matches, feeds or indicators: the part to scroll to) is the tab's ?section=.
export function threatIntelRedirect(search: Search): string {
	const pairs = entries(search).filter(([k]) => k !== "tab" && k !== "section");
	const old = entries(search).find(([k]) => k === "tab")?.[1] ?? entries(search).find(([k]) => k === "section")?.[1];
	const q = new URLSearchParams({ tab: "threat_intel" });
	const section = threatIntelSectionOf(old);
	if (section) q.set("section", section);
	for (const [k, v] of pairs) q.append(k, v);
	return `${SECURITY_RULES_PATH}?${q.toString()}`;
}
