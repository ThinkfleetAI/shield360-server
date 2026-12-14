import getMessage from "@/constants/messages";
import { withAudit } from "@/lib/audit/route";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { revokeEdgeInstance } from "@/lib/platform/edge/store";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: revokes a Shield360 Edge instance of the current environment: its
// collector token stops working for policy, reports and heartbeats. The
// instance keeps serving traffic on its cached policy (it fails open).

const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

async function DELETEHandler(_request: Request, context: { params: { id: string } }) {
	const m = getMessage();
	const id = context?.params?.id;
	if (typeof id !== "string" || !ID_PATTERN.test(id)) {
		return Response.json({ err: m.EDGE_ID_INVALID }, { status: 400 });
	}
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	if (!(await revokeEdgeInstance(session.databaseConfigId, id))) {
		return Response.json({ err: m.EDGE_INSTANCE_NOT_FOUND }, { status: 404 });
	}
	return Response.json({ revoked: true });
}

export const DELETE = withResolvedParams(withAudit(withCurrentOrganisationPermission("collector.manage", DELETEHandler)));
