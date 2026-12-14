import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { readJsonBody, routeId, withAlertScope } from "@/lib/alerts/route";
import { deleteMonitor, monitorDetail, updateMonitor } from "@/lib/uptime/store";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: uptime monitors.
// GET    /api/telemetry/uptime/[id]?range=24h|7d|30d — status, uptime, response times and recent checks.
// PATCH  /api/telemetry/uptime/[id] — change it.
// DELETE /api/telemetry/uptime/[id] — remove it (its open alert resolves).

async function GETHandler(request: Request, context: { params: Record<string, string> }) {
	const id = await routeId(context);
	const range = new URL(request.url).searchParams.get("range");
	return withAlertScope(request, (scope) => monitorDetail(scope, id, range));
}

async function PATCHHandler(request: Request, context: { params: Record<string, string> }) {
	const [bad, body] = await readJsonBody(request);
	if (bad) return bad;
	const id = await routeId(context);
	return withAlertScope(request, (scope) => updateMonitor(scope, id, body));
}

async function DELETEHandler(request: Request, context: { params: Record<string, string> }) {
	const id = await routeId(context);
	return withAlertScope(request, async (scope) => {
		await deleteMonitor(scope, id);
		return { id };
	});
}

export const GET = withResolvedParams(withRouteAccess("observability.read", GETHandler));
export const PATCH = withResolvedParams(withRouteAccess("alerts.manage", withAudit(PATCHHandler)));
export const DELETE = withResolvedParams(withRouteAccess("alerts.manage", withAudit(DELETEHandler)));
