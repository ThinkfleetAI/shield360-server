import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { handleAppendPanel } from "@/lib/query-dashboards/server";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: query dashboards — "Add to dashboard" from a Query page: one panel
// added below the dashboard's others, checked by the query engine's validator.

async function POSTHandler(request: Request, context: { params: { id: string } }) {
	return handleAppendPanel(request, context.params.id);
}

export const POST = withResolvedParams(withRouteAccess("dashboard.update", withAudit(POSTHandler)));
