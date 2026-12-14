import getMessage from "@/constants/messages";
import { withAudit } from "@/lib/audit/route";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { listEdgeInstances, MAX_EDGE_CLEAR_HOURS, MIN_EDGE_CLEAR_HOURS, revokeOldEdgeInstances } from "@/lib/platform/edge/store";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";

export const dynamic = "force-dynamic";

// SHIELD: GET /api/edge/instances — the Shield360 Edge instances enrolled in
// the current environment, with what each last reported in its heartbeat.
//
// SHIELD: Edge instances page — DELETE /api/edge/instances?olderThanHours=N
// clears old instances: it revokes, in the current environment only, every
// instance not seen for that many hours (24 to 8760). Every Edge pod restart
// enrolls a new instance, so dead pods pile up; this is "Clear old instances".
// It needs collector.manage, as revoking one instance does, and is audited.

async function GETHandler() {
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	return Response.json({ instances: await listEdgeInstances(session.databaseConfigId) });
}

async function DELETEHandler(request: Request) {
	const m = getMessage();
	const params = new URL(request.url).searchParams;
	const raw = params.getAll("olderThanHours");
	const hours = raw.length === 1 && /^[0-9]{1,5}$/.test(raw[0]) ? Number(raw[0]) : NaN;
	if (!Number.isInteger(hours) || hours < MIN_EDGE_CLEAR_HOURS || hours > MAX_EDGE_CLEAR_HOURS) {
		return Response.json({ err: m.EDGE_CLEAR_OLD_INVALID(MIN_EDGE_CLEAR_HOURS, MAX_EDGE_CLEAR_HOURS) }, { status: 400 });
	}
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	return Response.json({ revoked: await revokeOldEdgeInstances(session.databaseConfigId, hours) });
}

export const GET = withCurrentOrganisationPermission("collector.read", GETHandler);
export const DELETE = withAudit(withCurrentOrganisationPermission("collector.manage", DELETEHandler));
