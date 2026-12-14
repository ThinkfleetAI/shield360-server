import { withRouteAccess } from "@/lib/access/route-access";
import { withAlertScope } from "@/lib/alerts/route";
import { alertsMeta } from "@/lib/alerts/service";

export const dynamic = "force-dynamic";

// GET /api/alerting/meta — the rule types and alert kinds, whether email can
// be sent from this deployment, and whether the caller may change anything
// (for the screen; every change is checked again on the server).

async function GETHandler(request: Request) {
	return withAlertScope(request, async (scope) => alertsMeta(scope));
}

export const GET = withRouteAccess("alerts.read", GETHandler);
