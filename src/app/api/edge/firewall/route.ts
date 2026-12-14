import { withAudit } from "@/lib/audit/route";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { FIREWALL_LIMITS } from "@/lib/platform/edge/firewall";
import { getFirewallSettings } from "@/lib/platform/edge/firewall-store";
import { listEdgeInstances } from "@/lib/platform/edge/store";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { EDGE_LISTENERS_API, movedToRules } from "@/lib/security/rules/moved";

export const dynamic = "force-dynamic";

// SHIELD: GET/PUT /api/edge/firewall — Edge firewall listeners defined in the
// console for the current environment, and what each Edge instance reports
// about its listeners (names, ports, state, counts and plain-sentence
// issues; never addresses or payloads). Edge enforces; this only stores the
// settings, which reach Edge in the platform policy's edgeFirewall section.
// SHIELD: Edge firewall rules — read only now: a PUT answers 410 with the
// route it moved to (PUT /api/security/rules/edge-listeners).

async function GETHandler() {
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	const [settings, instances] = await Promise.all([getFirewallSettings(session.databaseConfigId), listEdgeInstances(session.databaseConfigId)]);
	return Response.json({
		settings,
		limits: FIREWALL_LIMITS,
		instances: instances.filter((i) => i.status !== "revoked").map((i) => ({ id: i.id, name: i.name, status: i.status, version: i.version, firewall: i.firewall ?? null })),
	});
}

/** SHIELD: Edge firewall rules — listeners are set in Security → Rules → Protection settings now. */
async function PUTHandler() {
	return movedToRules(EDGE_LISTENERS_API);
}

export const GET = withCurrentOrganisationPermission("collector.read", GETHandler);
export const PUT = withAudit(withCurrentOrganisationPermission("collector.manage", PUTHandler));
