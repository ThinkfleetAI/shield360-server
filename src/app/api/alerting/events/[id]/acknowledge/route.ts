import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { readOptionalJsonBody, routeId, withAlertScope } from "@/lib/alerts/route";
// SHIELD: alert silences — acknowledgements can lapse, be sticky, and be taken back.
import { acknowledgeOne, unacknowledgeOne } from "@/lib/alerts/actions";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// POST   /api/alerting/events/[id]/acknowledge — records who has seen to an
//        alert. Acknowledging does not resolve it: a rule still resolves it
//        when its condition clears. Optional body: { sticky?: boolean,
//        expiresAt?: ISO time } — a non-sticky acknowledgement (the default)
//        is cleared if the alert's severity rises; one with an expiry lapses.
// DELETE /api/alerting/events/[id]/acknowledge — takes the acknowledgement back.

async function POSTHandler(request: Request, context: { params: Record<string, string> }) {
	const [bad, body] = await readOptionalJsonBody(request);
	if (bad) return bad;
	const id = await routeId(context);
	return withAlertScope(request, (scope) => acknowledgeOne(scope, id, body));
}

async function DELETEHandler(request: Request, context: { params: Record<string, string> }) {
	const id = await routeId(context);
	return withAlertScope(request, (scope) => unacknowledgeOne(scope, id));
}

export const POST = withResolvedParams(withRouteAccess("alerts.manage", withAudit(POSTHandler)));
export const DELETE = withResolvedParams(withRouteAccess("alerts.manage", withAudit(DELETEHandler)));
