import { withRouteAccess } from "@/lib/access/route-access";
import { withAlertScope } from "@/lib/alerts/route";
import { listIssues } from "@/lib/issues/store";

export const dynamic = "force-dynamic";

// SHIELD: error tracking — the issues of the caller's project and data source.
// GET /api/telemetry/issues?status=open|resolved|ignored&sort=last_seen|count|first_seen&service=…

async function GETHandler(request: Request) {
	const url = new URL(request.url);
	return withAlertScope(request, (scope) =>
		listIssues(scope, { status: url.searchParams.get("status"), sort: url.searchParams.get("sort"), service: url.searchParams.get("service") })
	);
}

export const GET = withRouteAccess("observability.read", GETHandler);
