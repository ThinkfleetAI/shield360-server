import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { readJsonBody, withAlertScope } from "@/lib/alerts/route";
import { createMonitor, listMonitors } from "@/lib/uptime/store";

export const dynamic = "force-dynamic";

// SHIELD: uptime monitors of the caller's project.
// GET  /api/telemetry/uptime — the monitors with status and uptime, and the plan's monitor count.
// POST /api/telemetry/uptime — add one (refused past the plan's count).

async function GETHandler(request: Request) {
	return withAlertScope(request, (scope) => listMonitors(scope));
}

async function POSTHandler(request: Request) {
	const [bad, body] = await readJsonBody(request);
	if (bad) return bad;
	return withAlertScope(request, (scope) => createMonitor(scope, body), 201);
}

export const GET = withRouteAccess("observability.read", GETHandler);
export const POST = withRouteAccess("alerts.manage", withAudit(POSTHandler));
