import { withAudit } from "@/lib/audit/route";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { defaultHoneypots } from "@/lib/platform/edge/honeypots";
import { getHoneypotSettings, readHoneypotView } from "@/lib/platform/edge/honeypots-store";
import { listEdgeInstances } from "@/lib/platform/edge/store";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { HONEYPOTS_API, movedToRules } from "@/lib/security/rules/moved";

export const dynamic = "force-dynamic";

// SHIELD: GET/PUT /api/edge/honeypots — the environment's honeypot switch and
// mode, what each Edge instance reports, and the last day's hits grouped by
// actor (labels, client networks and counts; never a crumb or the secret).
// The secret is created on the first save and never leaves the server except
// in an Edge instance's platform policy.
// SHIELD: Edge firewall rules — read only now: a PUT answers 410 with the
// route it moved to (PUT /api/security/rules/honeypots).

async function GETHandler() {
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	const [settings, instances] = await Promise.all([getHoneypotSettings(session.databaseConfigId), listEdgeInstances(session.databaseConfigId)]);
	let view = null;
	let viewFailed = false;
	try {
		view = await readHoneypotView(session.databaseConfigId);
	} catch {
		viewFailed = true;
	}
	return Response.json({
		settings: settings ?? defaultHoneypots(),
		instances: instances.filter((i) => i.status !== "revoked").map((i) => ({ id: i.id, name: i.name, status: i.status, honeypots: i.honeypots ?? null })),
		view,
		viewFailed,
	});
}

/** SHIELD: Edge firewall rules — the honeypot settings are in Security → Rules → Protection settings now. */
async function PUTHandler() {
	return movedToRules(HONEYPOTS_API);
}

export const GET = withCurrentOrganisationPermission("collector.read", GETHandler);
export const PUT = withAudit(withCurrentOrganisationPermission("collector.manage", PUTHandler));
