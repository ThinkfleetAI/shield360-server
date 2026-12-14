import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { readJsonBody, withAlertScope } from "@/lib/alerts/route";
import { createPolicy, listPolicies } from "@/lib/incidents/store";

export const dynamic = "force-dynamic";

// SHIELD: escalation policies of the caller's project.
// GET  /api/alerting/escalation-policies — the policies, oldest first (the first match opens the incident).
// POST /api/alerting/escalation-policies — add one.

async function GETHandler(request: Request) {
	return withAlertScope(request, (scope) => listPolicies(scope));
}

async function POSTHandler(request: Request) {
	const [bad, body] = await readJsonBody(request);
	if (bad) return bad;
	return withAlertScope(request, (scope) => createPolicy(scope, body), 201);
}

export const GET = withRouteAccess("alerts.read", GETHandler);
export const POST = withRouteAccess("alerts.manage", withAudit(POSTHandler));
