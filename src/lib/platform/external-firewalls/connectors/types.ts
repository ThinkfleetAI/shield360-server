import type { Actor, ExternalFirewallProvider, FirewallAction, RemoteRuleView } from "../model";
import type { ProviderError } from "../http";

// SHIELD: external firewalls — the contract every provider client meets.
//
// A connector reads every rule on the firewall it was given (Shield360's own
// and everyone else's, so the settings page can show both), and applies a
// plan of Shield360-owned additions and removals. The planner (planner.ts)
// decides the plan and only ever puts owned rules in `remove`; connectors
// check ownership again before they delete anything.
//
// The network layer (lib/platform/connectors/cloud-firewall) has its own,
// narrower contract for security-group allow rules (CloudFirewallConnector).
// The security group client here implements it too (aws-security-group.ts
// asCloudFirewallConnector) and network-resolver.ts registers it, so port
// rules reach the groups attached here.

/** One Shield360-owned entry as the firewall should hold it. */
export type DesiredEntry = {
	/** 16 hex characters, written into the rule's name or description. */
	key: string;
	actor: Actor;
	action: FirewallAction;
	/** URL path prefixes; empty means the whole site. */
	paths: string[];
	/** Short human words written next to the key ("block 203.0.113.7 on /login"). */
	label: string;
};

/** A rule as read from the provider. */
export type RemoteRule = RemoteRuleView & {
	/** Provider-specific data a removal needs (a priority, a ruleset id, an IP set name). */
	meta?: Record<string, string | number>;
};

export type Plan = { add: DesiredEntry[]; remove: RemoteRule[] };

export type ApplyResult = {
	/** Entry key → the provider's reference for the rule written. */
	added: Record<string, string>;
	removed: string[];
	failed: { key: string | null; ref: string | null; error: ProviderError }[];
};

export interface ExternalFirewallConnector {
	readonly provider: ExternalFirewallProvider;
	/** Proves the credentials work and the firewall exists; throws ProviderError. */
	test(): Promise<void>;
	readRules(): Promise<RemoteRule[]>;
	apply(plan: Plan): Promise<ApplyResult>;
}
