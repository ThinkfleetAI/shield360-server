import { withRouteAccess } from "@/lib/access/route-access";
import { withAlertScope } from "@/lib/alerts/route";
import { suggestSlo } from "@/lib/slo/store";

export const dynamic = "force-dynamic";

// SHIELD: service level objectives.
// GET /api/telemetry/slos/suggest?service=&indicator=&latencyThresholdMs=&uptimeMonitorId= —
// how the app has done lately, and a target it already meets.

async function GETHandler(request: Request) {
	const params = new URL(request.url).searchParams;
	return withAlertScope(request, (scope) => suggestSlo(scope, params));
}

export const GET = withRouteAccess("observability.read", GETHandler);
