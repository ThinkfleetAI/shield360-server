import getMessage from "@/constants/messages";
import { withAudit } from "@/lib/audit/route";
import {
	getIngestPipelinePolicy,
	parseIngestPipelinePolicy,
	updateIngestPipelinePolicy,
} from "@/lib/platform/ingest/pipeline";
import { collectorPipelineState, syncCollectorPipeline } from "@/lib/platform/ingest/sync";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import asaw from "@/utils/asaw";

export const dynamic = "force-dynamic";

// SHIELD: the ingest pipeline settings for the signed-in user's current
// database config — attribute mapping, secret redaction, ingest-time pricing
// and the organisation's own redaction patterns. A save is applied to the
// platform's own write path at once and, for the database the bundled
// collector serves, rendered and pushed to every collector through the OpAMP
// server; the answer says what each collector made of it.

async function GETHandler() {
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	const [err, policy] = await asaw(getIngestPipelinePolicy(session.databaseConfigId));
	if (err || !policy) {
		return Response.json({ err: getMessage().OPERATION_FAILED }, { status: 500 });
	}
	const collector = await collectorPipelineState(session.databaseConfigId).catch(() => ({ applies: false as const }));
	return Response.json({ policy, collector });
}

async function PUTHandler(request: Request) {
	const m = getMessage();
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;

	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	}
	const [parseErr, policy] = parseIngestPipelinePolicy(body);
	if (parseErr || !policy) {
		return Response.json({ err: parseErr }, { status: 400 });
	}

	const [err, saved] = await asaw(
		updateIngestPipelinePolicy(session.databaseConfigId, policy, session.userId)
	);
	if (err || !saved) {
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
	const collector = await syncCollectorPipeline(session.databaseConfigId).catch((syncErr) => ({
		applies: true as const,
		reachable: false,
		agents: [],
		pushed: { ok: false as const, error: syncErr instanceof Error ? syncErr.message : String(syncErr) },
	}));
	return Response.json({ policy: saved, collector });
}

export const GET = withCurrentOrganisationPermission("collector:read", GETHandler);
export const PUT = withAudit(withCurrentOrganisationPermission("collector:policy", PUTHandler));
