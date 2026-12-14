import { withRouteAccess } from "@/lib/access/route-access";
import { withAlertScope } from "@/lib/alerts/route";
import { listProblems } from "@/lib/problems/store";

export const dynamic = "force-dynamic";

// SHIELD: problems — the caller's environment's problems, open first, with
// the tile counts. GET /api/telemetry/problems?status=open|closed|all

async function GETHandler(request: Request) {
	const status = new URL(request.url).searchParams.get("status");
	return withAlertScope(request, (scope) => listProblems(scope, status));
}

export const GET = withRouteAccess("observability.read", GETHandler);
