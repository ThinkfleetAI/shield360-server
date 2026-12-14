import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { readJsonBody, withAlertScope } from "@/lib/alerts/route";
import { bulkAlerts } from "@/lib/alerts/actions";

export const dynamic = "force-dynamic";

// SHIELD: alert silences.
// POST /api/alerting/events/bulk — { action: "acknowledge" | "unacknowledge" |
//      "snooze" | "unsnooze", ids: up to 100 alert ids, ...the action's own
//      fields }. Alerts outside the caller's project are counted as missing.

async function POSTHandler(request: Request) {
	const [bad, body] = await readJsonBody(request);
	if (bad) return bad;
	return withAlertScope(request, (scope) => bulkAlerts(scope, body));
}

export const POST = withRouteAccess("alerts.manage", withAudit(POSTHandler));
