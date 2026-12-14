import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { readJsonBody, withAlertScope } from "@/lib/alerts/route";
import { explainSend } from "@/lib/alerts/explain";

export const dynamic = "force-dynamic";

// SHIELD: POST /api/alerting/explain/send — { kind, severity, channelId }:
// send a made-up alert of that kind and severity to one channel for real.
// The same permission as a channel test.

async function POSTHandler(request: Request) {
	const [bad, body] = await readJsonBody(request);
	if (bad) return bad;
	return withAlertScope(request, (scope) => explainSend(scope, body));
}

export const POST = withRouteAccess("alerts.manage", withAudit(POSTHandler));
