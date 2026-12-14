import getMessage from "@/constants/messages";
import { withAudit } from "@/lib/audit/route";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { defaultHoneypots, parseHoneypotSettings } from "@/lib/platform/edge/honeypots";
import { getHoneypotSettings, readHoneypotView, saveHoneypotSettings } from "@/lib/platform/edge/honeypots-store";
import { listEdgeInstances } from "@/lib/platform/edge/store";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";

export const dynamic = "force-dynamic";

// SHIELD: Edge firewall rules — GET/PUT /api/security/rules/honeypots: the
// environment's honeypot switch and mode (Security → Rules → Protection
// settings → Honeypots), what each Edge instance reports, and the last day's
// hits grouped by actor (labels, client networks and counts; never a crumb or
// the secret). The built-in "decoy hit blocks the source" rule is always on
// and is not a setting. The secret is created on the first save and never
// leaves the server except in an Edge instance's platform policy.
// (Was PUT /api/edge/honeypots.)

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

async function PUTHandler(request: Request) {
	const m = getMessage();
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	let body: unknown;
	try {
		const text = await request.text();
		if (text.length > 4096) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 413 });
		body = JSON.parse(text);
	} catch {
		return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	}
	const parsed = parseHoneypotSettings(body);
	if (!parsed.ok) return Response.json({ err: m.HP_INVALID, problem: parsed.problem }, { status: 400 });
	return Response.json({ settings: await saveHoneypotSettings(session.databaseConfigId, session.userId, parsed.settings) });
}

export const GET = withCurrentOrganisationPermission("collector.read", GETHandler);
export const PUT = withAudit(withCurrentOrganisationPermission("collector.manage", PUTHandler));
