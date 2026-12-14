import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { readJsonBody, routeId, withAlertScope } from "@/lib/alerts/route";
import { snoozeOne, unsnoozeOne } from "@/lib/alerts/actions";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: alert silences.
// POST   /api/alerting/events/[id]/snooze — { until: ISO time } or { minutes }:
//        send nothing about the alert (no repeats, no escalation) until then,
//        at most 30 days ahead.
// DELETE /api/alerting/events/[id]/snooze — end the snooze now.

async function POSTHandler(request: Request, context: { params: Record<string, string> }) {
	const [bad, body] = await readJsonBody(request);
	if (bad) return bad;
	const id = await routeId(context);
	return withAlertScope(request, (scope) => snoozeOne(scope, id, body));
}

async function DELETEHandler(request: Request, context: { params: Record<string, string> }) {
	const id = await routeId(context);
	return withAlertScope(request, (scope) => unsnoozeOne(scope, id));
}

export const POST = withResolvedParams(withRouteAccess("alerts.manage", withAudit(POSTHandler)));
export const DELETE = withResolvedParams(withRouteAccess("alerts.manage", withAudit(DELETEHandler)));
