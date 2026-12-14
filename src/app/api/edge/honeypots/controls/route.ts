import getMessage from "@/constants/messages";
import { withAudit } from "@/lib/audit/route";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { HP_LIMITS, parseHoneypotControls, portCollisions } from "@/lib/platform/edge/honeypot-controls";
import { decoyPreview } from "@/lib/platform/edge/honeypot-preview";
import { parseReportedHoneypots } from "@/lib/platform/edge/honeypots";
import { crumbSecretIfAny, getHoneypotControls, readRealPaths, saveHoneypotControls } from "@/lib/platform/edge/honeypots-store";
import { listEdgeInstances } from "@/lib/platform/edge/store";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";

export const dynamic = "force-dynamic";

// SHIELD: honeypot controls — GET/PUT /api/edge/honeypots/controls: the
// environment's Honeypots panel (placement, rotation, exclusions, words,
// decoy paths turned off, how long each depth blocks, console decoy ports,
// per-route overrides), with today's decoys made server side for the
// reserved test identity and the collisions found against the real routes
// and the instances' reports. Reads need collector.read; changes need
// collector.manage and are audited. The body is parsed strictly. The floor
// (any hit blocks everywhere) is not a setting.

async function GETHandler() {
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	const id = session.databaseConfigId;
	const [{ controls, saved }, instances, secret, realPaths] = await Promise.all([
		getHoneypotControls(id),
		listEdgeInstances(id),
		crumbSecretIfAny(id).catch(() => null),
		readRealPaths(id).catch(() => null),
	]);
	const live = instances.filter((i) => i.status !== "revoked");
	const reports = live.map((i) => ({ id: i.id, name: i.name, v2: (i.capabilities ?? []).includes("honeypots.v2"), issues: parseReportedHoneypots(i.honeypots)?.issues ?? [] }));
	const preview = secret ? decoyPreview(secret, controls, realPaths ?? []) : null;
	const collisions = [...(preview?.collisions ?? []), ...portCollisions(controls, reports)];
	return Response.json({ controls, saved, preview, collisions, realPathsFailed: realPaths === null, instances: reports });
}

async function PUTHandler(request: Request) {
	const m = getMessage();
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	let body: unknown;
	try {
		const text = await request.text();
		if (text.length > HP_LIMITS.body) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 413 });
		body = JSON.parse(text);
	} catch {
		return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	}
	const parsed = parseHoneypotControls(body);
	if (!parsed.ok) return Response.json({ err: m.HPC_INVALID, problem: parsed.problem, field: parsed.field ?? null }, { status: 400 });
	return Response.json({ controls: await saveHoneypotControls(session.databaseConfigId, session.userId, parsed.controls) });
}

export const GET = withCurrentOrganisationPermission("collector.read", GETHandler);
export const PUT = withAudit(withCurrentOrganisationPermission("collector.manage", PUTHandler));
