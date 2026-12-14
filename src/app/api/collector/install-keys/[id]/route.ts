import getMessage from "@/constants/messages";
import { withAudit } from "@/lib/audit/route";
import { revokeInstallKey } from "@/lib/platform/collector/enrollment";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { withResolvedParams } from "@/lib/next/route-params";

// Revokes an install key. Machines it already enrolled keep reporting.
async function DELETEHandler(_request: Request, context: { params: { id: string } }) {
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	const revoked = await revokeInstallKey(session.databaseConfigId, context.params.id);
	if (!revoked) {
		return Response.json({ err: getMessage().COLLECTOR_INSTALL_KEY_NOT_FOUND }, { status: 404 });
	}
	return Response.json({ revoked: true });
}

export const DELETE = withResolvedParams(withAudit(
	withCurrentOrganisationPermission("collector:manage", DELETEHandler)
));
