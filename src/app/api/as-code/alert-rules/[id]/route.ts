import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { readJsonBody, routeId, withAlertScope } from "@/lib/alerts/route";
import { deleteRule, getRule, updateRule } from "@/lib/alerts/service";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: configuration as code (the Terraform provider).
// GET    /api/as-code/alert-rules/[id] — one rule of the caller's project (404 when it is not one).
// PATCH  /api/as-code/alert-rules/[id] — change it (its type is fixed).
// DELETE /api/as-code/alert-rules/[id] — remove it, closing its open alert.

async function GETHandler(request: Request, context: { params: Record<string, string> }) {
	const id = await routeId(context);
	return withAlertScope(request, (scope) => getRule(scope, id));
}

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

export const GET = withResolvedParams(withRouteAccess("alerts.read", GETHandler));
export const PATCH = withResolvedParams(withRouteAccess("alerts.manage", withAudit(PATCHHandler)));
export const DELETE = withResolvedParams(withRouteAccess("alerts.manage", withAudit(DELETEHandler)));
