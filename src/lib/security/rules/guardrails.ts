import { blockRefusal } from "@/lib/platform/edge/block-address";
import { protectionOf } from "@/lib/platform/response-rules/decide";
import { canonical } from "@/lib/platform/response-rules/shared";
import { isThresholdRule, isWholeFamily, ruleContent, type SecurityRule, type SecurityRuleSet } from "./model";

// SHIELD: security rules engine — what a rule may never do, checked before a
// save (and again as Edge is served, serve.ts). The response rules' own
// guardrails, applied to rules people write:
//
//   private      a block or challenge of a private, loopback or reserved range
//   too_wide     of a network wider than a /16 (IPv4) or /32 (IPv6)
//   caller       of the address the person saving is using now
//   our_people   of the addresses the organization's people used Shield360
//                from in the last 7 days (the audit trail's own records)
//   too_broad    every request from anyone (it would take the apps down)
//
// "Any address" (0.0.0.0/0 and ::/0) is a rule about traffic, not addresses,
// and is never refused for being wide.
//
// Given the rule set in force (`before`), only what a save changes is judged:
// a rule already in force, unchanged, is not refused again, and in an Edge
// deny list (an imported one) only the addresses the save adds are checked.

export type GuardrailReason = "private" | "too_wide" | "invalid" | "caller_address" | "console_address" | "our_people" | "too_broad";
export type GuardrailRefusal = { index: number; ruleId: string; reason: GuardrailReason; address?: string };

const same = (a: SecurityRule | undefined, b: SecurityRule) => !!a && JSON.stringify(ruleContent(a)) === JSON.stringify(ruleContent(b));
const denyListOf = (r: SecurityRule | undefined) => (r && r.enabled && r.threat.kind === "edge_entry" && r.threat.entry.type === "access" && r.threat.entry.list === "deny" ? r.threat.entry.cidrs : []);

/** The first rule that breaks a guardrail, or null. Only enabled block and challenge rules are checked. */
export function checkGuardrails(set: SecurityRuleSet, people: ReadonlySet<string>, callerAddress: string | null, before: SecurityRuleSet | null = null): GuardrailRefusal | null {
	const caller = callerAddress && !blockRefusal(callerAddress) ? canonical(callerAddress) : null;
	const old = new Map((before?.rules ?? []).map((r) => [r.id, r]));
	for (const [index, rule] of set.rules.entries()) {
		if (!rule.enabled || (rule.action.type !== "block" && rule.action.type !== "challenge")) continue;
		// SHIELD: one rules engine — a threshold rule acts on one client at a time, through the response guardrails
		// (allow list, private and console addresses, the narrowest network), checked as it acts.
		if (isThresholdRule(rule)) continue;
		if (same(old.get(rule.id), rule)) continue;
		const refuse = (reason: GuardrailReason, address?: string): GuardrailRefusal => ({ index, ruleId: rule.id, reason, ...(address ? { address } : {}) });
		if (rule.threat.kind === "edge_entry") {
			const had = new Set(denyListOf(old.get(rule.id)).map(canonical));
			for (const cidr of denyListOf(rule)) {
				if (had.has(canonical(cidr))) continue;
				const refused = blockRefusal(cidr);
				if (refused) return refuse(refused, cidr);
				if (caller && protectionOf(cidr, new Set([caller])) === "console_address") return refuse("caller_address", cidr);
				if (protectionOf(cidr, people) === "console_address") return refuse("console_address", cidr);
			}
			continue;
		}
		if (rule.source.kind === "our_people") return refuse("our_people");
		if (rule.source.kind === "any" && rule.threat.kind === "any_request" && !rule.target.paths.length && !rule.target.methods.length) return refuse("too_broad");
		if (rule.source.kind !== "cidr") continue;
		for (const cidr of rule.source.cidrs) {
			if (isWholeFamily(cidr)) {
				if (rule.threat.kind === "any_request" && !rule.target.paths.length && !rule.target.methods.length) return refuse("too_broad", cidr);
				continue;
			}
			const refused = blockRefusal(cidr);
			if (refused) return refuse(refused, cidr);
			if (caller && protectionOf(cidr, new Set([caller])) === "console_address") return refuse("caller_address", cidr);
			if (protectionOf(cidr, people) === "console_address") return refuse("console_address", cidr);
		}
	}
	return null;
}

/** Whether an address must be dropped from what Edge is sent to deny or challenge. */
export const refusedAtEdge = (address: string) => blockRefusal(address) !== null;
