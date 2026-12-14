import type { EdgeWafSettings } from "@/lib/platform/edge/waf-settings";

// SHIELD: response rules — what reaches Edge. Active challenges and blocks
// are added to the environment's Edge lists as the policy is served
// (edgeWaf.access.deny and .challenge), never written into the firewall
// settings people edit: an expired or undone one simply stops being sent,
// and a person's own deny-list entries are never touched. Edge applies the
// lists with its next policy read (shield360.policy_refresh, 5 minutes by
// default); an Edge that checks the access version (delivery.ts) reads the
// policy within seconds of a change.

export function withResponseDecisions(waf: EdgeWafSettings, decisions: { deny: string[]; challenge: string[] }): EdgeWafSettings & { access: EdgeWafSettings["access"] & { challenge?: string[] } } {
	if (!decisions.deny.length && !decisions.challenge.length) return waf;
	const deny = Array.from(new Set([...waf.access.deny, ...decisions.deny]));
	// Edge's own allow list is never challenged (Edge skips allow-listed clients too).
	const challenge = decisions.challenge.filter((a) => !deny.includes(a));
	return { ...waf, access: { ...waf.access, deny, ...(challenge.length ? { challenge } : {}) } };
}
