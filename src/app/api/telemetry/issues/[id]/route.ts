import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { readJsonBody, routeId, withAlertScope } from "@/lib/alerts/route";
import { issueDetail, setIssueStatus } from "@/lib/issues/store";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: error tracking.
// GET   /api/telemetry/issues/[id] — one issue.
// PATCH /api/telemetry/issues/[id] — { status: "resolved" | "ignored" | "open" }.

async function GETHandler(request: Request, context: { params: Record<string, string> }) {
	const id = await routeId(context);
	return withAlertScope(request, (scope) => issueDetail(scope, id));
}

async function PATCHHandler(request: Request, context: { params: Record<string, string> }) {
	const [bad, body] = await readJsonBody(request);
	if (bad) return bad;
	const id = await routeId(context);
	return withAlertScope(request, (scope) => setIssueStatus(scope, id, body));
}

export const GET = withResolvedParams(withRouteAccess("observability.read", GETHandler));
export const PATCH = withResolvedParams(withRouteAccess("alerts.manage", withAudit(PATCHHandler)));
