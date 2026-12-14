import getMessage from "@/constants/messages";
import { withAudit } from "@/lib/audit/route";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { deleteCharge } from "@/lib/platform/collector/subscriptions";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// Removes a charge entered by mistake. Scoped by tenant, so a charge id from
// another account removes nothing.

async function DELETEHandler(
	_request: Request,
	context: { params: { chargeId: string } }
) {
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	const deleted = await deleteCharge(session.databaseConfigId, context.params.chargeId);
	if (!deleted) {
		return Response.json({ err: getMessage().OPERATION_FAILED }, { status: 404 });
	}
	return Response.json({ deleted: true });
}

export const DELETE = withResolvedParams(withAudit(
	withCurrentOrganisationPermission("costs.manage", DELETEHandler)
));
