import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { readJsonBody, withAlertScope } from "@/lib/alerts/route";
import { createSlo, listSlos } from "@/lib/slo/store";

export const dynamic = "force-dynamic";

// SHIELD: service level objectives of the caller's environment.
// GET  /api/telemetry/slos?service= — the SLOs with status, budget left and burn rate (one app's with service).
// POST /api/telemetry/slos — add one.

async function GETHandler(request: Request) {
	const service = new URL(request.url).searchParams.get("service");
	return withAlertScope(request, (scope) => listSlos(scope, { service }));
}

async function POSTHandler(request: Request) {
	const [bad, body] = await readJsonBody(request);
	if (bad) return bad;
	return withAlertScope(request, (scope) => createSlo(scope, body), 201);
}

export const GET = withRouteAccess("observability.read", GETHandler);
export const POST = withRouteAccess("alerts.manage", withAudit(POSTHandler));
