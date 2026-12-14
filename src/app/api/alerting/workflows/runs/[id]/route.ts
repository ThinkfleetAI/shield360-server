import { withRouteAccess } from "@/lib/access/route-access";
import { routeId } from "@/lib/alerts/route";
import { withAutomationScope } from "@/lib/automation/route";
import { getRun } from "@/lib/automation/store";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: automation workflows — one run with each step's outcome.
// GET /api/alerting/workflows/runs/[id]

async function GETHandler(request: Request, context: { params: Record<string, string> }) {
	const id = await routeId(context);
	return withAutomationScope(request, (scope) => getRun(scope, id));
}

export const GET = withResolvedParams(withRouteAccess("automation.read", GETHandler));
