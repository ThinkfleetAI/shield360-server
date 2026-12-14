import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { readJsonBody, routeId } from "@/lib/alerts/route";
import { withAutomationScope } from "@/lib/automation/route";
import { deleteWorkflow, getWorkflow, updateWorkflow } from "@/lib/automation/store";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: one automation workflow of the caller's environment.
// GET /api/alerting/workflows/[id], PUT (replace it), DELETE (with its runs).

type Context = { params: Record<string, string> };

async function GETHandler(request: Request, context: Context) {
	const id = await routeId(context);
	return withAutomationScope(request, (scope) => getWorkflow(scope, id));
}

async function PUTHandler(request: Request, context: Context) {
	const [bad, body] = await readJsonBody(request);
	if (bad) return bad;
	const id = await routeId(context);
	return withAutomationScope(request, (scope) => updateWorkflow(scope, id, body));
}

async function DELETEHandler(request: Request, context: Context) {
	const id = await routeId(context);
	return withAutomationScope(request, (scope) => deleteWorkflow(scope, id));
}

export const GET = withResolvedParams(withRouteAccess("automation.read", GETHandler));
export const PUT = withResolvedParams(withRouteAccess("automation.manage", withAudit(PUTHandler)));
export const DELETE = withResolvedParams(withRouteAccess("automation.manage", withAudit(DELETEHandler)));
