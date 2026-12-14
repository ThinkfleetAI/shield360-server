import { withRouteAccess } from "@/lib/access/route-access";
import { withAlertScope } from "@/lib/alerts/route";
import { listAlerts, parseInboxQuery } from "@/lib/alerts/service";

export const dynamic = "force-dynamic";

// GET /api/alerting/events?status=open|acknowledged|resolved|all&severity=&kind=&cursor=&limit=
// — the alerts inbox for the caller's project, newest first.

async function GETHandler(request: Request) {
	const [err, query] = parseInboxQuery(new URL(request.url).searchParams);
	if (err || !query) return Response.json({ err }, { status: 400 });
	return withAlertScope(request, (scope) => listAlerts(scope, query));
}

export const GET = withRouteAccess("alerts.read", GETHandler);
