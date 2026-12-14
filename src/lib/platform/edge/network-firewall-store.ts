import type { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import { getRuleSet } from "@/lib/security/rules/store";
import { edgeNetworkFirewallPolicy, readStoredNetworkFirewall, type NetworkFirewallSettings, type NfwGroup } from "./network-firewall";

// SHIELD: Edge network firewall — the console's security-group style rules,
// stored per environment (database configuration). Server only.
// SHIELD: Edge firewall rules — the rules are the rule set's now (edge_firewall
// rules); this keeps the named groups (IP sets) and any rules not moved yet.

export async function getNetworkFirewallSettings(databaseConfigId: string): Promise<NetworkFirewallSettings> {
	const row = await prisma.edgeNetworkFirewallSettings.findUnique({ where: { databaseConfigId } });
	return readStoredNetworkFirewall(row ? { groups: row.groups, rules: row.rules } : {});
}

/** SHIELD: Edge firewall rules — when the environment's rules moved into the rule set (null: not yet, or it never had any). */
export async function networkFirewallMovedAt(databaseConfigId: string): Promise<string | null> {
	const row = await prisma.edgeNetworkFirewallSettings.findUnique({ where: { databaseConfigId }, select: { rulesMovedAt: true } });
	return row?.rulesMovedAt?.toISOString() ?? null;
}

/** SHIELD: Edge firewall rules — saves the IP sets only; the rules are the rule set's. */
export async function saveIpSets(databaseConfigId: string, userId: string, groups: NfwGroup[]): Promise<NetworkFirewallSettings> {
	const json = groups as unknown as Prisma.InputJsonValue;
	await prisma.edgeNetworkFirewallSettings.upsert({
		where: { databaseConfigId },
		create: { databaseConfigId, groups: json, updatedByUserId: userId },
		update: { groups: json, updatedByUserId: userId },
	});
	return getNetworkFirewallSettings(databaseConfigId);
}

/**
 * The edgeNetworkFirewall section for one Edge instance of this environment.
 * Rules still in the old table move into the rule set first (a failed move
 * serves them as before). Throws when the settings or the rule set cannot be
 * read: the policy route then fails, and Edge keeps the rules it last had
 * rather than lifting one.
 */
/** SHIELD: Edge firewall log rules — `log`: the instance reported it reads log rules (sent to no other Edge). */
export async function edgeNetworkFirewallFor(databaseConfigId: string, instanceId: string | null = null, log = false): Promise<Record<string, unknown> | undefined> {
	let settings = await getNetworkFirewallSettings(databaseConfigId);
	if (settings.rules.length) {
		const { importQuietly } = await import("@/lib/security/rules/import");
		if ((await importQuietly(databaseConfigId))?.imported) settings = await getNetworkFirewallSettings(databaseConfigId);
	}
	const stored = await getRuleSet(databaseConfigId);
	return edgeNetworkFirewallPolicy(settings, stored.version > 0 ? stored.set : null, instanceId, log);
}
