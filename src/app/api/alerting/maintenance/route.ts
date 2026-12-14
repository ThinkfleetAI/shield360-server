import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { readJsonBody, withAlertScope } from "@/lib/alerts/route";
import { createWindow, listWindows } from "@/lib/alerts/maintenance-store";

export const dynamic = "force-dynamic";

// SHIELD: alert maintenance windows (scheduled downtimes) of the caller's project.
// GET  /api/alerting/maintenance — the windows, with whether each is on now.
// POST /api/alerting/maintenance — add one.

async function GETHandler(request: Request) {
	return withAlertScope(request, (scope) => listWindows(scope));
}

async function POSTHandler(request: Request) {
	const [bad, body] = await readJsonBody(request);
	if (bad) return bad;
	return withAlertScope(request, (scope) => createWindow(scope, body), 201);
}

export const GET = withRouteAccess("alerts.read", GETHandler);
export const POST = withRouteAccess("alerts.manage", withAudit(POSTHandler));
