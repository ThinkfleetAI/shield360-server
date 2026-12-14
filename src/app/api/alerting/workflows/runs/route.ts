import { withRouteAccess } from "@/lib/access/route-access";
import { withAutomationScope } from "@/lib/automation/route";
import { listRuns } from "@/lib/automation/store";

export const dynamic = "force-dynamic";

// SHIELD: automation workflows — the environment's run history, newest first.
// GET /api/alerting/workflows/runs?status=&workflowId=

async function GETHandler(request: Request) {
	const params = new URL(request.url).searchParams;
	return withAutomationScope(request, (scope) => listRuns(scope, { status: params.get("status"), workflowId: params.get("workflowId") }));
}

export const GET = withRouteAccess("automation.read", GETHandler);
