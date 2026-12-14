import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { routeId, withAlertScope } from "@/lib/alerts/route";
import { acknowledgeIncident } from "@/lib/incidents/store";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: incidents.
// POST /api/alerting/incidents/[id]/acknowledge — acknowledges the incident as the
// caller. Doing it twice changes nothing; everyone paged is told once.

async function POSTHandler(request: Request, context: { params: Record<string, string> }) {
	const id = await routeId(context);
	return withAlertScope(request, (scope) => acknowledgeIncident(scope, id));
}

export const POST = withResolvedParams(withRouteAccess("alerts.manage", withAudit(POSTHandler)));
