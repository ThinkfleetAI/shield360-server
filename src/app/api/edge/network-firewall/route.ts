import { withAudit } from "@/lib/audit/route";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { NFW_LIMITS, nfwRuleOf } from "@/lib/platform/edge/network-firewall";
import { getNetworkFirewallSettings, networkFirewallMovedAt } from "@/lib/platform/edge/network-firewall-store";
import { listEdgeInstances } from "@/lib/platform/edge/store";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { movedToRules, RULES_API } from "@/lib/security/rules/moved";
import { getRuleSet } from "@/lib/security/rules/store";

export const dynamic = "force-dynamic";

// SHIELD: GET/PUT /api/edge/network-firewall — the security-group style rules
// for Edge's stateful network firewall in the current environment, and what
// each Edge instance reports (state, mode, rule ids in force, hits, issues;
// never addresses). Edge enforces; this only stores the rules, which reach
// Edge in the platform policy's edgeNetworkFirewall section.
//
// SHIELD: Edge firewall rules — the rules are rules of the rules engine now
// (Security → Rules, PUT /api/security/rules) and the groups are its IP sets
// (PUT /api/security/rules/ip-sets). GET keeps its shape for old readers: the
// rule set's Edge firewall rules in the old form (rules not moved yet first),
// with movedAt; PUT answers 410 with where it moved.

async function GETHandler() {
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	const [settings, instances, stored, movedAt] = await Promise.all([
		getNetworkFirewallSettings(session.databaseConfigId),
		listEdgeInstances(session.databaseConfigId),
		getRuleSet(session.databaseConfigId),
		networkFirewallMovedAt(session.databaseConfigId),
	]);
	const engine = stored.set.rules.map(nfwRuleOf).filter((r): r is NonNullable<typeof r> => r !== null);
	return Response.json({
		settings: { groups: settings.groups, rules: [...settings.rules, ...engine] },
		limits: NFW_LIMITS,
		movedAt,
		managedIn: RULES_API,
		instances: instances.filter((i) => i.status !== "revoked").map((i) => ({ id: i.id, name: i.name, status: i.status, version: i.version, networkFirewall: i.networkFirewall ?? null })),
	});
}

async function PUTHandler() {
	return movedToRules(RULES_API);
}

export const GET = withCurrentOrganisationPermission("collector.read", GETHandler);
export const PUT = withAudit(withCurrentOrganisationPermission("collector.manage", PUTHandler));
