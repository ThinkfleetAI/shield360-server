import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { readOptionalJsonBody, routeId, withAlertScope } from "@/lib/alerts/route";
import { createBurnRateRules } from "@/lib/slo/store";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: service level objectives.
// POST /api/telemetry/slos/[id]/alert-rules { channelIds? } — add the page and ticket burn-rate rules.

async function POSTHandler(request: Request, context: { params: Record<string, string> }) {
	const [bad, body] = await readOptionalJsonBody(request);
	if (bad) return bad;
	const id = await routeId(context);
	return withAlertScope(request, (scope) => createBurnRateRules(scope, id, body), 201);
}

export const POST = withResolvedParams(withRouteAccess("alerts.manage", withAudit(POSTHandler)));
