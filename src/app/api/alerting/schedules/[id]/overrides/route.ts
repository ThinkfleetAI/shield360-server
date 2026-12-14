import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { readJsonBody, routeId, withAlertScope } from "@/lib/alerts/route";
import { addOverride, removeOverride } from "@/lib/incidents/store";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: on-call overrides.
// POST   /api/alerting/schedules/[id]/overrides — { userId, startsAt, endsAt }: someone covers the schedule.
// DELETE /api/alerting/schedules/[id]/overrides?overrideId=… — remove one.

async function POSTHandler(request: Request, context: { params: Record<string, string> }) {
	const [bad, body] = await readJsonBody(request);
	if (bad) return bad;
	const id = await routeId(context);
	return withAlertScope(request, (scope) => addOverride(scope, id, body), 201);
}

async function DELETEHandler(request: Request, context: { params: Record<string, string> }) {
	const id = await routeId(context);
	const overrideId = new URL(request.url).searchParams.get("overrideId");
	return withAlertScope(request, (scope) => removeOverride(scope, id, overrideId));
}

export const POST = withResolvedParams(withRouteAccess("alerts.manage", withAudit(POSTHandler)));
export const DELETE = withResolvedParams(withRouteAccess("alerts.manage", withAudit(DELETEHandler)));
