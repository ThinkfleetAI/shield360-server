import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { routeId, withAlertScope } from "@/lib/alerts/route";
import { removeAlertConnection } from "@/lib/alerts/service";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// DELETE /api/alerting/connections/[id] — disconnect a workspace: the app's
// token is revoked at Slack, and channels that posted through it are switched off.

async function DELETEHandler(request: Request, context: { params: Record<string, string> }) {
	const id = await routeId(context);
	return withAlertScope(request, async (scope) => {
		await removeAlertConnection(scope, id);
		return { id };
	});
}

export const DELETE = withResolvedParams(withRouteAccess("alerts.manage", withAudit(DELETEHandler)));
