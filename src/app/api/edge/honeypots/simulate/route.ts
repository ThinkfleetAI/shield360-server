import getMessage from "@/constants/messages";
import { withAudit } from "@/lib/audit/route";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { requestHoneypotSimulation } from "@/lib/platform/edge/honeypots-store";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";

export const dynamic = "force-dynamic";

// SHIELD: honeypot controls — POST /api/edge/honeypots/simulate { maxLevel }:
// "Simulate a hit". Every Edge that reads the honeypot controls drives the
// reserved test identity (192.0.2.1, TEST-NET-1) through the trail on its
// next policy read and reports each step as a test hit, which AI Defense and
// the Honeypots view show marked as a test. Nothing is blocked: no address
// joins a block list, nothing fans out, no firewall changes. Needs
// collector.manage; audited.

async function POSTHandler(request: Request) {
	const m = getMessage();
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	let body: unknown;
	try {
		const text = await request.text();
		if (text.length > 256) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 413 });
		body = text ? JSON.parse(text) : {};
	} catch {
		return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	}
	const raw = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
	const level = raw?.maxLevel ?? 4;
	if (!raw || Object.keys(raw).some((k) => k !== "maxLevel") || typeof level !== "number" || !Number.isInteger(level) || level < 1 || level > 4) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	const run = await requestHoneypotSimulation(session.databaseConfigId, level);
	if (!run) return Response.json({ err: m.HPC_SIMULATE_NOT_SET }, { status: 409 });
	return Response.json({ id: run.id, maxLevel: level });
}

export const POST = withAudit(withCurrentOrganisationPermission("collector.manage", POSTHandler));
