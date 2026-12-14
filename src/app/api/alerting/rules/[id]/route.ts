import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { readJsonBody, routeId, withAlertScope } from "@/lib/alerts/route";
import { deleteRule, updateRule } from "@/lib/alerts/service";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// PATCH  /api/alerting/rules/[id] — change a rule (its type is fixed); turning
//        it off closes its open alert.
// DELETE /api/alerting/rules/[id] — remove it, closing its open alert.

async function PATCHHandler(request: Request, context: { params: Record<string, string> }) {
	const [bad, body] = await readJsonBody(request);
	if (bad) return bad;
	const id = await routeId(context);
	return withAlertScope(request, (scope) => updateRule(scope, id, body));
}

async function DELETEHandler(request: Request, context: { params: Record<string, string> }) {
	const id = await routeId(context);
	return withAlertScope(request, async (scope) => {
		await deleteRule(scope, id);
		return { id };
	});
}

export const PATCH = withResolvedParams(withRouteAccess("alerts.manage", withAudit(PATCHHandler)));
export const DELETE = withResolvedParams(withRouteAccess("alerts.manage", withAudit(DELETEHandler)));
