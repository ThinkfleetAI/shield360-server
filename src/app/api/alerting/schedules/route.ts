import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { readJsonBody, withAlertScope } from "@/lib/alerts/route";
import { createSchedule, listSchedules } from "@/lib/incidents/store";

export const dynamic = "force-dynamic";

// SHIELD: on-call schedules of the caller's project.
// GET  /api/alerting/schedules — the schedules, with who is on call now.
// POST /api/alerting/schedules — add one.

async function GETHandler(request: Request) {
	return withAlertScope(request, (scope) => listSchedules(scope));
}

async function POSTHandler(request: Request) {
	const [bad, body] = await readJsonBody(request);
	if (bad) return bad;
	return withAlertScope(request, (scope) => createSchedule(scope, body), 201);
}

export const GET = withRouteAccess("alerts.read", GETHandler);
export const POST = withRouteAccess("alerts.manage", withAudit(POSTHandler));
