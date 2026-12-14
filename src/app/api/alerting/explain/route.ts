import { withRouteAccess } from "@/lib/access/route-access";
import { readJsonBody, withAlertScope } from "@/lib/alerts/route";
import { explainRouting } from "@/lib/alerts/explain";

export const dynamic = "force-dynamic";

// SHIELD: "why didn't I get paged?"
// POST /api/alerting/explain — { alertId } or { kind, severity }: rule by rule,
//      whether the alert would be sent from the caller's project, where, and
//      why not. Sends nothing, changes nothing: a read.

async function POSTHandler(request: Request) {
	const [bad, body] = await readJsonBody(request);
	if (bad) return bad;
	return withAlertScope(request, (scope) => explainRouting(scope, body));
}

export const POST = withRouteAccess("alerts.read", POSTHandler);
