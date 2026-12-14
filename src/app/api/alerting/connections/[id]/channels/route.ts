import { withRouteAccess } from "@/lib/access/route-access";
import { routeId, withAlertScope } from "@/lib/alerts/route";
import { listConnectionChannels } from "@/lib/alerts/service";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// GET /api/alerting/connections/[id]/channels — the channels the connected
// app can post to, for picking one when a channel is added or changed.

async function GETHandler(request: Request, context: { params: Record<string, string> }) {
	const id = await routeId(context);
	return withAlertScope(request, (scope) => listConnectionChannels(scope, id));
}

export const GET = withResolvedParams(withRouteAccess("alerts.manage", GETHandler));
