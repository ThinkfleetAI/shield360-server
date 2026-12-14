import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { readJsonBody, routeId, withAlertScope } from "@/lib/alerts/route";
import { deleteChannel, updateChannel } from "@/lib/alerts/service";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// PATCH  /api/alerting/channels/[id] — rename, turn on or off, or replace what
//        is stored; leaving the secret out keeps the current one.
// DELETE /api/alerting/channels/[id] — remove it; rules stop naming it.

async function PATCHHandler(request: Request, context: { params: Record<string, string> }) {
	const [bad, body] = await readJsonBody(request);
	if (bad) return bad;
	const id = await routeId(context);
	return withAlertScope(request, (scope) => updateChannel(scope, id, body));
}

async function DELETEHandler(request: Request, context: { params: Record<string, string> }) {
	const id = await routeId(context);
	return withAlertScope(request, async (scope) => {
		await deleteChannel(scope, id);
		return { id };
	});
}

export const PATCH = withResolvedParams(withRouteAccess("alerts.manage", withAudit(PATCHHandler)));
export const DELETE = withResolvedParams(withRouteAccess("alerts.manage", withAudit(DELETEHandler)));
