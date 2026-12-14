import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { routeId, withAlertScope } from "@/lib/alerts/route";
import { resolveIncident } from "@/lib/incidents/store";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: incidents.
// POST /api/alerting/incidents/[id]/resolve — resolves the incident as the
// caller. Doing it twice changes nothing; everyone paged is told once.
// SHIELD: incident memory — an optional body { fixKind, note? } says how it
// was fixed; it is recorded for later investigations (also on an incident
// already resolved). An empty body resolves without a fix; malformed JSON is a 400.

async function POSTHandler(request: Request, context: { params: Record<string, string> }) {
	const id = await routeId(context);
	const text = await request.text().catch(() => "");
	let body: unknown = null;
	if (text.trim()) {
		try {
			body = JSON.parse(text);
		} catch {
			return Response.json({ err: getMessage().MALFORMED_INPUTS }, { status: 400 });
		}
	}
	return withAlertScope(request, (scope) => resolveIncident(scope, id, body));
}

export const POST = withResolvedParams(withRouteAccess("alerts.manage", withAudit(POSTHandler)));
