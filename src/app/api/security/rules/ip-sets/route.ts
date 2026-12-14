import getMessage from "@/constants/messages";
import { withAudit } from "@/lib/audit/route";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { NFW_LIMITS, parseNetworkFirewallSettings } from "@/lib/platform/edge/network-firewall";
import { getNetworkFirewallSettings, networkFirewallMovedAt, saveIpSets } from "@/lib/platform/edge/network-firewall-store";
import { listEdgeInstances } from "@/lib/platform/edge/store";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { getRuleSet } from "@/lib/security/rules/store";

export const dynamic = "force-dynamic";

// SHIELD: Edge firewall rules — GET/PUT /api/security/rules/ip-sets: the named
// address lists (IP sets) Edge firewall rules may name as their peer, for the
// current environment (Security → Rules → Protection settings → Edge
// firewall), and what each Edge instance's packet firewall reports (state,
// mode, rule ids in force, hits, issues; never addresses). The rules
// themselves are rule set rules (PUT /api/security/rules). A set a rule still
// names cannot be removed (409 naming the rules): Edge would refuse the whole
// section for it. (Was the groups half of PUT /api/edge/network-firewall.)

const MAX_BODY = 256 * 1024;

async function GETHandler() {
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	const [settings, instances, movedAt] = await Promise.all([getNetworkFirewallSettings(session.databaseConfigId), listEdgeInstances(session.databaseConfigId), networkFirewallMovedAt(session.databaseConfigId)]);
	return Response.json({
		ipSets: settings.groups,
		limits: { ipSets: NFW_LIMITS.groups, addressesPerSet: NFW_LIMITS.addressesPerGroup },
		movedAt,
		instances: instances.filter((i) => i.status !== "revoked").map((i) => ({ id: i.id, name: i.name, status: i.status, version: i.version, networkFirewall: i.networkFirewall ?? null })),
	});
}

async function PUTHandler(request: Request) {
	const m = getMessage();
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	let body: unknown;
	try {
		const text = await request.text();
		if (text.length > MAX_BODY) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 413 });
		body = JSON.parse(text);
	} catch {
		return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	}
	if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some((k) => k !== "ipSets")) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	const parsed = parseNetworkFirewallSettings({ groups: (body as { ipSets?: unknown }).ipSets ?? [], rules: [] });
	if (!parsed.ok) return Response.json({ err: m.NFW_INVALID(parsed.problem, parsed.index), problem: parsed.problem, index: parsed.index ?? null }, { status: 400 });
	const names = new Set(parsed.settings.groups.map((g) => g.name));
	const { set } = await getRuleSet(session.databaseConfigId);
	const inUse = set.rules.filter((r) => r.threat.kind === "edge_firewall" && r.threat.ipSets.some((g) => !names.has(g)));
	if (inUse.length) return Response.json({ err: m.SR_IP_SET_IN_USE(inUse.map((r) => r.name).slice(0, 5).join(", ")), problem: "ip_set_in_use", rules: inUse.map((r) => r.id) }, { status: 409 });
	const saved = await saveIpSets(session.databaseConfigId, session.userId, parsed.settings.groups);
	return Response.json({ ipSets: saved.groups });
}

export const GET = withCurrentOrganisationPermission("collector.read", GETHandler);
export const PUT = withAudit(withCurrentOrganisationPermission("collector.manage", PUTHandler));
