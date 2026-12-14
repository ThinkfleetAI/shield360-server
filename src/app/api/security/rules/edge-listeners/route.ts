import getMessage from "@/constants/messages";
import { withAudit } from "@/lib/audit/route";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { FIREWALL_LIMITS, parseFirewallSettings } from "@/lib/platform/edge/firewall";
import { getFirewallSettings, saveFirewallSettings } from "@/lib/platform/edge/firewall-store";
import { listEdgeInstances } from "@/lib/platform/edge/store";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";

export const dynamic = "force-dynamic";

// SHIELD: Edge firewall rules — GET/PUT /api/security/rules/edge-listeners:
// Edge's TCP and UDP listeners for the current environment (Security → Rules
// → Protection settings → Edge firewall), and what each Edge instance reports
// about them (names, ports, state, counts and plain-sentence issues; never
// addresses or payloads). Listeners are configuration, not rules: who may
// reach them is decided by the rules (port and Edge firewall rules). Edge
// enforces; this only stores them, and they reach Edge in the platform
// policy's edgeFirewall section, as before. (Was PUT /api/edge/firewall.)

const MAX_BODY = 64 * 1024;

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
	const parsed = parseFirewallSettings(body);
	if (!parsed.ok) return Response.json({ err: m.EFW_INVALID(parsed.problem, parsed.index), problem: parsed.problem, index: parsed.index ?? null }, { status: 400 });
	return Response.json({ settings: await saveFirewallSettings(session.databaseConfigId, session.userId, parsed.settings) });
}

export const GET = withCurrentOrganisationPermission("collector.read", GETHandler);
export const PUT = withAudit(withCurrentOrganisationPermission("collector.manage", PUTHandler));
