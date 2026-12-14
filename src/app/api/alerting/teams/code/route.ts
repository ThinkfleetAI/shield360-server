import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { withAlertScope } from "@/lib/alerts/route";
import { createTeamsLinkCode } from "@/lib/alerts/service";

export const dynamic = "force-dynamic";

// POST /api/alerting/teams/code — a single-use, 15-minute code to post in a
// Teams team ("@Shield360 link ABCD-EFGH") to link it to this organisation.

async function POSTHandler(request: Request) {
	return withAlertScope(request, (scope) => createTeamsLinkCode(scope), 201);
}

export const POST = withRouteAccess("alerts.manage", withAudit(POSTHandler));
