import { withRouteAccess } from "@/lib/access/route-access";
import { withAlertScope } from "@/lib/alerts/route";
import { servicesOverview } from "@/lib/apm/read";
import { LIST_RANGES, isApmRange } from "@/lib/apm/shared";

export const dynamic = "force-dynamic";

// SHIELD: APM — every service of the caller's project and environment with its
// requests, errors, latency and Apdex over the range (a day at most).
// GET /api/telemetry/services?range=15m|1h|6h|24h

async function GETHandler(request: Request) {
	const range = new URL(request.url).searchParams.get("range");
	return withAlertScope(request, (scope) => servicesOverview(scope.databaseConfigId, isApmRange(range) && LIST_RANGES.includes(range) ? range : "1h"));
}

export const GET = withRouteAccess("observability.read", GETHandler);
