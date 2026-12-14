import { withRouteAccess } from "@/lib/access/route-access";
import { withAlertScope } from "@/lib/alerts/route";
import { serviceMap } from "@/lib/apm/read";
import { MAP_RANGES, isApmRange } from "@/lib/apm/shared";

export const dynamic = "force-dynamic";

// SHIELD: APM — the service map of the caller's project and environment: who
// calls whom, and the databases and hosts they call (six hours at most).
// GET /api/telemetry/services/map?range=15m|1h|6h

async function GETHandler(request: Request) {
	const range = new URL(request.url).searchParams.get("range");
	return withAlertScope(request, (scope) => serviceMap(scope.databaseConfigId, isApmRange(range) && MAP_RANGES.includes(range) ? range : "1h"));
}

export const GET = withRouteAccess("observability.read", GETHandler);
