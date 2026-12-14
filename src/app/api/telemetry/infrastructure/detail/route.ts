import { withRouteAccess } from "@/lib/access/route-access";
import { withAlertScope } from "@/lib/alerts/route";
import { infraDetail } from "@/lib/infrastructure/kube-read";
import { parseDetailRequest } from "@/lib/infrastructure/detail-request";

export const dynamic = "force-dynamic";

// SHIELD: infrastructure — one tab (metrics, logs, traces or events) of a
// host's, node's or pod's detail in the caller's project and environment.
// GET /api/telemetry/infrastructure/detail?kind=host|node|pod&name=…&namespace=…&tab=metrics&range=1h

async function GETHandler(request: Request) {
	const parsed = parseDetailRequest(new URL(request.url).searchParams);
	if ("error" in parsed) return Response.json({ err: parsed.error }, { status: 400 });
	return withAlertScope(request, (scope) => infraDetail(scope.databaseConfigId, parsed.target, parsed.tab, parsed.range));
}

export const GET = withRouteAccess("observability.read", GETHandler);
