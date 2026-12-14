import { withRouteAccess } from "@/lib/access/route-access";
import { withAlertScope } from "@/lib/alerts/route";
import { listAlertConnections } from "@/lib/alerts/service";

export const dynamic = "force-dynamic";

// GET /api/alerting/connections — the chat workspaces this organisation
// connected, and how many channels post through each. Never their tokens.

async function GETHandler(request: Request) {
	return withAlertScope(request, (scope) => listAlertConnections(scope));
}

export const GET = withRouteAccess("alerts.read", GETHandler);
