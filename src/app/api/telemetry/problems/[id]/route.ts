import { withRouteAccess } from "@/lib/access/route-access";
import { routeId, withAlertScope } from "@/lib/alerts/route";
import { problemDetail } from "@/lib/problems/store";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: problems — one problem: its root cause and evidence, blast radius,
// signals, mini map, incident and Rex's summary when one was asked for.
// GET /api/telemetry/problems/[id]

async function GETHandler(request: Request, context: { params: Record<string, string> }) {
	const id = await routeId(context);
	return withAlertScope(request, (scope) => problemDetail(scope, id));
}

export const GET = withResolvedParams(withRouteAccess("observability.read", GETHandler));
