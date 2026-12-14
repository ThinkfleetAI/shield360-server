import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { readJsonBody, withAlertScope } from "@/lib/alerts/route";
import { createRule, listRules } from "@/lib/alerts/service";

export const dynamic = "force-dynamic";

// GET  /api/alerting/rules — the alert rules of the caller's project.
// POST /api/alerting/rules — add one. It watches the caller's current project
// and database config; neither is taken from the body.

async function GETHandler(request: Request) {
	return withAlertScope(request, (scope) => listRules(scope));
}

async function POSTHandler(request: Request) {
	const [bad, body] = await readJsonBody(request);
	if (bad) return bad;
	return withAlertScope(request, (scope) => createRule(scope, body), 201);
}

export const GET = withRouteAccess("alerts.read", GETHandler);
export const POST = withRouteAccess("alerts.manage", withAudit(POSTHandler));
