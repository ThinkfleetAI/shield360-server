import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { readJsonBody, withAlertScope } from "@/lib/alerts/route";
import { createDashboardDefinition } from "@/lib/platform/manage-dashboard/definition";

export const dynamic = "force-dynamic";

// SHIELD: configuration as code (the Terraform provider), with a project API
// key or a session.
// POST /api/as-code/dashboards — a dashboard from its JSON document (the
// export format), in the caller's environment (the key's own database config).

async function POSTHandler(request: Request) {
	const [bad, body] = await readJsonBody(request);
	if (bad) return bad;
	return withAlertScope(request, (scope) => createDashboardDefinition(body, scope.databaseConfigId), 201);
}

export const POST = withRouteAccess("dashboard.create", withAudit(POSTHandler));
