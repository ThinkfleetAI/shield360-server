import getMessage from "@/constants/messages";
import { withAudit } from "@/lib/audit/route";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { releaseSeat } from "@/lib/platform/collector/subscriptions";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// Releases a seat. The row is kept and marked released rather than deleted, so
// "who had this seat in March" remains answerable.

async function DELETEHandler(
	_request: Request,
	context: { params: { seatId: string } }
) {
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	const released = await releaseSeat(
		session.databaseConfigId,
		context.params.seatId
	);
	if (!released) {
		return Response.json({ err: getMessage().OPERATION_FAILED }, { status: 404 });
	}
	return Response.json({ released: true });
}

export const DELETE = withResolvedParams(withAudit(
	withCurrentOrganisationPermission("costs.manage", DELETEHandler)
));
