import { withRouteAccess } from "@/lib/access/route-access";
import { routeId, withAlertScope } from "@/lib/alerts/route";
import { incidentDetail } from "@/lib/incidents/store";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: incidents.
// GET /api/alerting/incidents/[id] — one incident with its timeline and alerts.

async function GETHandler(request: Request, context: { params: Record<string, string> }) {
	const id = await routeId(context);
	return withAlertScope(request, (scope) => incidentDetail(scope, id));
}

export const GET = withResolvedParams(withRouteAccess("alerts.read", GETHandler));
