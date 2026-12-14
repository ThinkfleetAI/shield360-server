import { withRouteAccess } from "@/lib/access/route-access";
import { withAlertScope } from "@/lib/alerts/route";
import { listIncidents } from "@/lib/incidents/store";

export const dynamic = "force-dynamic";

// SHIELD: incidents of the caller's project.
// GET /api/alerting/incidents?status=open|triggered|acknowledged|resolved|all

async function GETHandler(request: Request) {
	const status = new URL(request.url).searchParams.get("status");
	return withAlertScope(request, (scope) => listIncidents(scope, status));
}

export const GET = withRouteAccess("alerts.read", GETHandler);
