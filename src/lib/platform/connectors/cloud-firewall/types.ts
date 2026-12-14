import type { NetworkProtocol } from "@/lib/security/rules/model";

// SHIELD: network layer — the cloud firewall connector's contract. The rules
// engine compiles port rules into the ingress permissions a security group
// should hold (rules/compile.ts compileNetwork); a connector reads the
// groups the organization chose and, once one exists, applies a plan.
//
// AWS first: security groups in the customer's own account, reached through
// an IAM role Shield360 assumes (sts:AssumeRole with an external id). Azure
// NSGs and GCP firewall rules come later behind the same interface. Pure and
// client-safe: nothing here talks to a cloud.

export const CLOUD_FIREWALL_PROVIDERS = ["aws"] as const;
export type CloudFirewallProvider = (typeof CLOUD_FIREWALL_PROVIDERS)[number];

/** One ingress permission: a protocol, a port range and one source range (IPv4 or IPv6 CIDR). */
export type IngressPermission = { protocol: NetworkProtocol; fromPort: number; toPort: number; cidr: string; description: string };

/** What the engine writes is marked so: it never touches a permission it did not write. */
export const ENGINE_DESCRIPTION_PREFIX = "shield360 rule ";
export const engineDescription = (ruleId: string) => `${ENGINE_DESCRIPTION_PREFIX}${ruleId}`;
export const isEngineManaged = (p: Pick<IngressPermission, "description">) => p.description.startsWith(ENGINE_DESCRIPTION_PREFIX);

/** A security group as the connector reads it. */
export type SecurityGroupState = { id: string; name: string; ingress: IngressPermission[] };

/** The change one group needs: permissions to add, and engine-written ones to revoke. */
export type SecurityGroupChange = { groupId: string; add: IngressPermission[]; remove: IngressPermission[] };

/** Where an environment's port rules go: chosen by the organization, stored with the connector. */
export type CloudFirewallBinding = {
	provider: CloudFirewallProvider;
	/** AWS: the account, region and the role Shield360 assumes there (with its external id). */
	accountId: string;
	region: string;
	roleArn: string;
	securityGroupIds: string[];
};

export type ApplyResult = { applied: number; failed: { groupId: string; reason: string }[] };

/**
 * A connected cloud firewall. `describe` reads the chosen groups; `apply`
 * writes a plan. The rules engine only plans today ("what would change");
 * applying is a separate, audited step with its own PR.
 */
export interface CloudFirewallConnector {
	readonly provider: CloudFirewallProvider;
	readonly binding: Pick<CloudFirewallBinding, "provider" | "accountId" | "region" | "securityGroupIds">;
	describe(): Promise<SecurityGroupState[]>;
	apply(changes: SecurityGroupChange[]): Promise<ApplyResult>;
}

/** AWS's limit on inbound rules per security group (each source range is one rule). */
export const MAX_SG_INGRESS = 60;

const key = (p: IngressPermission) => `${p.protocol}|${p.fromPort}|${p.toPort}|${p.cidr}`;

/**
 * What each group needs to hold exactly the engine's permissions: add the
 * missing ones, revoke engine-written ones no rule asks for any more.
 * Permissions written by anyone else are never touched.
 */
export function planSecurityGroupChanges(desired: IngressPermission[], groups: SecurityGroupState[]): SecurityGroupChange[] {
	const want = new Map(desired.map((p) => [key(p), p]));
	return groups
		.map((g) => {
			const have = new Set(g.ingress.map(key));
			const add = Array.from(want.values()).filter((p) => !have.has(key(p)));
			const remove = g.ingress.filter((p) => isEngineManaged(p) && !want.has(key(p)));
			return { groupId: g.id, add, remove };
		})
		.filter((c) => c.add.length || c.remove.length);
}

/** Whether a permission written outside the engine lets a port range in. */
export function opensPort(p: IngressPermission, protocol: NetworkProtocol, fromPort: number, toPort: number): boolean {
	return !isEngineManaged(p) && p.protocol === protocol && p.fromPort <= toPort && p.toPort >= fromPort;
}
