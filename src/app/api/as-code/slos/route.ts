import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { readJsonBody, withAlertScope } from "@/lib/alerts/route";
import { createSlo } from "@/lib/slo/store";

export const dynamic = "force-dynamic";

// SHIELD: configuration as code (the Terraform provider), with a project API
// key or a session.
// POST /api/as-code/slos — add an SLO to the caller's environment (the key's own database config).

async function POSTHandler(request: Request) {
	const [bad, body] = await readJsonBody(request);
	if (bad) return bad;
	return withAlertScope(request, (scope) => createSlo(scope, body), 201);
}

export const POST = withRouteAccess("alerts.manage", withAudit(POSTHandler));
