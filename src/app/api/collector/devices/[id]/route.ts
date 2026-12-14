import getMessage from "@/constants/messages";
import { withAudit } from "@/lib/audit/route";
import { revokeCollectorDevice } from "@/lib/platform/collector/enrollment";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { withResolvedParams } from "@/lib/next/route-params";

// Revokes one machine's collector token. It stops reporting until enrolled again.
async function DELETEHandler(_request: Request, context: { params: { id: string } }) {
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	const revoked = await revokeCollectorDevice(session.databaseConfigId, context.params.id);
	if (!revoked) {
		return Response.json({ err: getMessage().COLLECTOR_DEVICE_NOT_FOUND }, { status: 404 });
	}
	return Response.json({ revoked: true });
}

export const DELETE = withResolvedParams(withAudit(
	withCurrentOrganisationPermission("collector:manage", DELETEHandler)
));
