import { createHash } from "crypto";
import type { SecurityRuleSet } from "@/lib/security/rules/model";
import { edgeAcceptsCidr, listenerForEdge, type FirewallSettings } from "./firewall";

// SHIELD: Edge firewall — the edgeFirewall section of the platform policy
// (app/api/collector/device/policy, cli/internal/edge/l4 PlatformSection):
// the console's listeners and the rules engine's port rules, in rule order
// (Edge applies the first that matches on a listener's port). Pure: the
// policy route reads the settings and the rule set and passes them in.

/** One port rule in Edge's wire format. */
export type EdgeNetworkRule = { id: string; action: "allow" | "block"; protocol: "tcp" | "udp"; fromPort: number; toPort: number; sources?: string[] };

/**
 * The port rules Edge can enforce, in order. A rule with an address Edge
 * would refuse is left out (Edge refuses the whole section for one bad
 * value); `skipped` names them so the page can say so.
 */
export function networkRulesForEdge(set: SecurityRuleSet | null): { rules: EdgeNetworkRule[]; skipped: string[] } {
	const rules: EdgeNetworkRule[] = [];
	const skipped: string[] = [];
	for (const r of set?.rules ?? []) {
		const t = r.threat;
		if (!r.enabled || t.kind !== "port") continue;
		if (r.action.type !== "allow" && r.action.type !== "block") continue;
		if (r.source.kind !== "any" && r.source.kind !== "cidr") continue;
		const sources = r.source.kind === "cidr" ? r.source.cidrs : [];
		if (!sources.every(edgeAcceptsCidr) || !/^[A-Za-z0-9_.:-]{1,64}$/.test(r.id)) {
			skipped.push(r.id);
			continue;
		}
		rules.push({ id: r.id, action: r.action.type, protocol: t.protocol, fromPort: t.fromPort, toPort: t.toPort, ...(sources.length ? { sources } : {}) });
	}
	return { rules: rules.slice(0, 512), skipped };
}

/** The edgeFirewall section, or undefined when there is nothing to send (Edge then follows its file alone). */
export function edgeFirewallPolicy(settings: FirewallSettings, set: SecurityRuleSet | null): Record<string, unknown> | undefined {
	const listeners = settings.listeners.map(listenerForEdge);
	const { rules: networkRules } = networkRulesForEdge(set);
	if (!listeners.length && !networkRules.length) return undefined;
	const content = { ...(listeners.length ? { listeners } : {}), ...(networkRules.length ? { networkRules } : {}) };
	const version = createHash("sha256").update(JSON.stringify(content)).digest("hex").slice(0, 16);
	return { version, ...content };
}
