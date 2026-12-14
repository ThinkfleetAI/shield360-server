import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { readJsonBody, routeId, withAlertScope } from "@/lib/alerts/route";
import { deleteDashboardDefinition, readDashboardDefinition, replaceDashboardDefinition } from "@/lib/platform/manage-dashboard/definition";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: configuration as code (the Terraform provider).
// GET    /api/as-code/dashboards/[id] — the dashboard as its JSON document (404 outside the caller's environment).
// PUT    /api/as-code/dashboards/[id] — replace its whole content, keeping its id.
// DELETE /api/as-code/dashboards/[id] — remove it and the widgets only it showed.

async function GETHandler(request: Request, context: { params: Record<string, string> }) {
	const id = await routeId(context);
	return withAlertScope(request, (scope) => readDashboardDefinition(id, scope.databaseConfigId));
}

async function PUTHandler(request: Request, context: { params: Record<string, string> }) {
	const [bad, body] = await readJsonBody(request);
	if (bad) return bad;
	const id = await routeId(context);
	return withAlertScope(request, (scope) => replaceDashboardDefinition(id, body, scope.databaseConfigId));
}

async function DELETEHandler(request: Request, context: { params: Record<string, string> }) {
	const id = await routeId(context);
	return withAlertScope(request, (scope) => deleteDashboardDefinition(id, scope.databaseConfigId));
}

export const GET = withResolvedParams(withRouteAccess("dashboard.read", GETHandler));
export const PUT = withResolvedParams(withRouteAccess("dashboard.update", withAudit(PUTHandler)));
export const DELETE = withResolvedParams(withRouteAccess("dashboard.delete", withAudit(DELETEHandler)));
