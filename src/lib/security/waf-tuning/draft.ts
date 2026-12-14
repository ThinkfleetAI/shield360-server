import { parseRule, ruleContent, type SecurityRule } from "@/lib/security/rules/model";
import { SECURITY_RULES_PATH } from "@/lib/security/rules/view";

// SHIELD: AI Defense — a proposed rule as a link: the Rules page opens it as
// a draft in the editor (?draftRule=), exactly like a RASP detection's
// "create a rule" link opens a draft expression. The link carries the rule
// only; the page parses it with the rules engine's own parser, and nothing is
// saved until a person who may manage policies saves it. Client-safe.

export const DRAFT_RULE_PARAM = "draftRule";
export const MAX_DRAFT_PARAM = 4_096;

const toBase64Url = (text: string) => {
	const bytes = new TextEncoder().encode(text);
	let bin = "";
	bytes.forEach((b) => (bin += String.fromCharCode(b)));
	return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

const fromBase64Url = (raw: string) => {
	const bin = atob(raw.replace(/-/g, "+").replace(/_/g, "/"));
	return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
};

export function encodeDraftRule(rule: SecurityRule): string {
	return toBase64Url(JSON.stringify({ ...ruleContent(rule), changedAt: null, changedByUserId: null }));
}

/** The draft a link carries, checked by the rules engine's parser; null when it is not a valid rule. Never trusted for change stamps. */
export function decodeDraftRule(raw: string | null | undefined): SecurityRule | null {
	if (!raw || raw.length > MAX_DRAFT_PARAM || !/^[A-Za-z0-9_-]+$/.test(raw)) return null;
	try {
		const parsed = parseRule(JSON.parse(fromBase64Url(raw)));
		return parsed.ok ? { ...parsed.rule, changedAt: null, changedByUserId: null } : null;
	} catch {
		return null;
	}
}

export function draftRuleHref(rule: SecurityRule): string {
	const q = new URLSearchParams();
	if (rule.target.apps.length === 1) q.set("app", rule.target.apps[0]);
	q.set(DRAFT_RULE_PARAM, encodeDraftRule(rule));
	return `${SECURITY_RULES_PATH}?${q.toString()}`;
}
