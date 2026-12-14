import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { readJsonBody, withAlertScope } from "@/lib/alerts/route";
import { createRule } from "@/lib/alerts/service";

export const dynamic = "force-dynamic";

// SHIELD: configuration as code (the Terraform provider), with a project API
// key or a session.
// POST /api/as-code/alert-rules — add a rule. It watches the caller's project
// and database config (the key's own, for a key); neither is taken from the body.

async function POSTHandler(request: Request) {
	const [bad, body] = await readJsonBody(request);
	if (bad) return bad;
	return withAlertScope(request, (scope) => createRule(scope, body), 201);
}

export const POST = withRouteAccess("alerts.manage", withAudit(POSTHandler));
