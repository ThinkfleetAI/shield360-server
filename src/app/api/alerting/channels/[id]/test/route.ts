import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { routeId, withAlertScope } from "@/lib/alerts/route";
import { testChannel } from "@/lib/alerts/service";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// POST /api/alerting/channels/[id]/test — send a test alert to the channel
// now and record whether it arrived. A PagerDuty test opens an incident and
// resolves it at once.

async function POSTHandler(request: Request, context: { params: Record<string, string> }) {
	const id = await routeId(context);
	return withAlertScope(request, (scope) => testChannel(scope, id));
}

export const POST = withResolvedParams(withRouteAccess("alerts.manage", withAudit(POSTHandler)));
