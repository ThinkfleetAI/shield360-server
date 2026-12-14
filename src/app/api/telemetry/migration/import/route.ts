import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { handleImport } from "@/lib/migration/server";

export const dynamic = "force-dynamic";

// SHIELD: migration — saves the selected dashboards (query dashboards),
// monitors (alert rules) and SLOs; the export is planned again on the server.
async function POSTHandler(request: Request) {
	return handleImport(request);
}

export const POST = withRouteAccess("dashboard.create", withAudit(POSTHandler));
