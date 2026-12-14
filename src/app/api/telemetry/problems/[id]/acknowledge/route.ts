import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { readOptionalJsonBody, routeId, withAlertScope } from "@/lib/alerts/route";
import { acknowledgeProblem } from "@/lib/problems/store";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: problems.
// POST /api/telemetry/problems/[id]/acknowledge — acknowledges the problem as
// the caller, and its incident while that is still triggered. Twice changes
// nothing. A body is not needed; malformed JSON is a 400.

async function POSTHandler(request: Request, context: { params: Record<string, string> }) {
	const [bad] = await readOptionalJsonBody(request);
	if (bad) return bad;
	const id = await routeId(context);
	return withAlertScope(request, (scope) => acknowledgeProblem(scope, id));
}

export const POST = withResolvedParams(withRouteAccess("alerts.manage", withAudit(POSTHandler)));
