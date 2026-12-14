import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { readJsonBody } from "@/lib/alerts/route";
import { withAutomationScope } from "@/lib/automation/route";
import { createWorkflow, listWorkflows } from "@/lib/automation/store";

export const dynamic = "force-dynamic";

// SHIELD: automation workflows of the caller's environment.
// GET  /api/alerting/workflows — the workflows, the tile counts and the channels a step may name.
// POST /api/alerting/workflows — add one (a new workflow starts in dry run unless the body says otherwise).

async function GETHandler(request: Request) {
	return withAutomationScope(request, (scope) => listWorkflows(scope));
}

async function POSTHandler(request: Request) {
	const [bad, body] = await readJsonBody(request);
	if (bad) return bad;
	return withAutomationScope(request, (scope) => createWorkflow(scope, body), 201);
}

export const GET = withRouteAccess("automation.read", GETHandler);
export const POST = withRouteAccess("automation.manage", withAudit(POSTHandler));
