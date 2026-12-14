import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAlertScope } from "@/lib/alerts/route";
import { serviceDetail } from "@/lib/apm/read";
import { isApmRange } from "@/lib/apm/shared";

export const dynamic = "force-dynamic";

// SHIELD: APM — one service: requests, errors and latency over time, its
// operations, and the databases and hosts it calls.
// GET /api/telemetry/services/detail?service=…&range=15m|1h|6h|24h|7d

const SERVICE = /^[^\u0000-\u001f]{1,200}$/;

async function GETHandler(request: Request) {
	const url = new URL(request.url);
	const service = url.searchParams.get("service");
	if (!service || !SERVICE.test(service)) return Response.json({ err: getMessage().MALFORMED_INPUTS }, { status: 400 });
	const range = url.searchParams.get("range");
	return withAlertScope(request, (scope) => serviceDetail(scope.databaseConfigId, service, isApmRange(range) ? range : "1h"));
}

export const GET = withRouteAccess("observability.read", GETHandler);
