import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { readJsonBody, routeId } from "@/lib/alerts/route";
import { withAutomationScope } from "@/lib/automation/route";
import { decideRun } from "@/lib/automation/store";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: automation workflows — approve or deny the remediation a run waits on.
// POST /api/alerting/workflows/runs/[id]/decision { decision: "approve" | "deny", comment? }
// Approving also needs the permission to take the action by hand, and with
// four-eyes on the workflow's last editor cannot approve it. Audited.

async function POSTHandler(request: Request, context: { params: Record<string, string> }) {
	const [bad, body] = await readJsonBody(request);
	if (bad) return bad;
	const id = await routeId(context);
	return withAutomationScope(request, (scope) => decideRun(scope, id, body));
}

export const POST = withResolvedParams(withRouteAccess("automation.approve", withAudit(POSTHandler)));
