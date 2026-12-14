import { withRouteAccess } from "@/lib/access/route-access";
import { withAnalystScope } from "@/lib/platform/analyst/scope";
import { getMissedThreats } from "@/lib/security/missed-threats/scan";

export const dynamic = "force-dynamic";

// SHIELD: AI Defense — GET /api/security/missed-threats: the last detector
// scan's findings for the caller's own environment (never one named by the
// request), most severe first, with what could not be checked and why.
// Postgres only. The findings were also raised as alerts.

async function GETHandler(request: Request) {
	return withAnalystScope(request, (scope) => getMissedThreats(scope.databaseConfigId));
}

export const GET = withRouteAccess("collector.read", GETHandler, { requireDbConfig: true });
