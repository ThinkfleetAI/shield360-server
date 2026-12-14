import { withRouteAccess } from "@/lib/access/route-access";
import { withAlertScope } from "@/lib/alerts/route";
import { parseDetailRequest } from "@/lib/infrastructure/detail-request";
import { resourceOf } from "@/lib/resources/read";

export const dynamic = "force-dynamic";

// SHIELD: resource merging — one host's, node's or pod's merged resource in
// the caller's project and environment: which sources reported it, under
// which names, and its attributes with conflicting values kept.
// GET /api/telemetry/infrastructure/resource?kind=host|node|pod&name=…&namespace=…

async function GETHandler(request: Request) {
	const parsed = parseDetailRequest(new URL(request.url).searchParams);
	if ("error" in parsed) return Response.json({ err: parsed.error }, { status: 400 });
	return withAlertScope(request, (scope) => resourceOf(scope.databaseConfigId, parsed.target));
}

export const GET = withRouteAccess("observability.read", GETHandler);
