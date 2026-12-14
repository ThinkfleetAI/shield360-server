import { withRouteAccess } from "@/lib/access/route-access";
import { withBehaviorScope } from "@/lib/behavior/scope";
import { getBehaviorSettings } from "@/lib/behavior/store";
import { readOverview } from "@/lib/behavior/traffic/view";

export const dynamic = "force-dynamic";

// GET /api/telemetry/behavior/learned
//
// SHIELD: behavior learning — the Learned behavior view of the caller's
// current environment (scope.ts: never an id from the request): anomalies
// ranked by severity, apps, agents and kinds of client with their learning
// status and next-window predictions, discovered behaviors, the protect rule
// and how the last learning run went per source.

async function GETHandler(request: Request) {
	return withBehaviorScope(request, async (scope) => {
		const settings = await getBehaviorSettings(scope.organisationId);
		return readOverview(scope, { enabled: settings.enabled, canManage: scope.canManage });
	});
}

export const GET = withRouteAccess("observability.read", GETHandler, { requireDbConfig: true });
