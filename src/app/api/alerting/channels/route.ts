import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { readJsonBody, withAlertScope } from "@/lib/alerts/route";
import { createChannel, listChannels } from "@/lib/alerts/service";

export const dynamic = "force-dynamic";

// GET  /api/alerting/channels — the organisation's channels. What is stored
//      for each (webhook URL, routing key, signing secret) is never returned,
//      only a masked hint.
// POST /api/alerting/channels — add one; its secret is encrypted before it is stored.

async function GETHandler(request: Request) {
	return withAlertScope(request, (scope) => listChannels(scope));
}

async function POSTHandler(request: Request) {
	const [bad, body] = await readJsonBody(request);
	if (bad) return bad;
	return withAlertScope(request, (scope) => createChannel(scope, body), 201);
}

export const GET = withRouteAccess("alerts.read", GETHandler);
export const POST = withRouteAccess("alerts.manage", withAudit(POSTHandler));
