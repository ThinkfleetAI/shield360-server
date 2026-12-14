import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { readJsonBody, routeId, withAlertScope } from "@/lib/alerts/route";
import { deleteSlo, sloDefinition, updateSlo } from "@/lib/slo/store";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: configuration as code (the Terraform provider).
// GET    /api/as-code/slos/[id] — the SLO as stored, without reading telemetry (404 outside the caller's environment).
// PATCH  /api/as-code/slos/[id] — change it.
// DELETE /api/as-code/slos/[id] — remove it and its burn-rate rules.

async function GETHandler(request: Request, context: { params: Record<string, string> }) {
	const id = await routeId(context);
	return withAlertScope(request, (scope) => sloDefinition(scope, id));
}

async function PATCHHandler(request: Request, context: { params: Record<string, string> }) {
	const [bad, body] = await readJsonBody(request);
	if (bad) return bad;
	const id = await routeId(context);
	return withAlertScope(request, (scope) => updateSlo(scope, id, body));
}

async function DELETEHandler(request: Request, context: { params: Record<string, string> }) {
	const id = await routeId(context);
	return withAlertScope(request, async (scope) => {
		await deleteSlo(scope, id);
		return { id };
	});
}

export const GET = withResolvedParams(withRouteAccess("observability.read", GETHandler));
export const PATCH = withResolvedParams(withRouteAccess("alerts.manage", withAudit(PATCHHandler)));
export const DELETE = withResolvedParams(withRouteAccess("alerts.manage", withAudit(DELETEHandler)));
