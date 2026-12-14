import getMessage from "@/constants/messages";
import { withAudit } from "@/lib/audit/route";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { revokeEdgeToken } from "@/lib/platform/edge/store";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: revokes a Shield360 Edge enrollment token of the current
// environment. New instances can no longer enroll with it; instances already
// enrolled keep their own credentials.

const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

async function DELETEHandler(_request: Request, context: { params: { id: string } }) {
	const m = getMessage();
	const id = context?.params?.id;
	if (typeof id !== "string" || !ID_PATTERN.test(id)) {
		return Response.json({ err: m.EDGE_ID_INVALID }, { status: 400 });
	}
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	if (!(await revokeEdgeToken(session.databaseConfigId, id))) {
		return Response.json({ err: m.EDGE_TOKEN_NOT_FOUND }, { status: 404 });
	}
	return Response.json({ revoked: true });
}

export const DELETE = withResolvedParams(withAudit(withCurrentOrganisationPermission("collector.manage", DELETEHandler)));
