import { withRouteAccess } from "@/lib/access/route-access";
import { withAlertScope } from "@/lib/alerts/route";
import { onCallMeta } from "@/lib/incidents/store";

export const dynamic = "force-dynamic";

// SHIELD: on-call — what the policy and schedule forms offer: the
// organisation's members and alert channels, the project's schedules and the
// alert kinds.
// GET /api/alerting/on-call

async function GETHandler(request: Request) {
	return withAlertScope(request, (scope) => onCallMeta(scope));
}

export const GET = withRouteAccess("alerts.read", GETHandler);
