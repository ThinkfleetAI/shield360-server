import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { importPersesDashboard, readPersesBody } from "@/lib/platform/manage-dashboard/perses-service";

export const dynamic = "force-dynamic";

// SHIELD: dashboards as code.
// POST /api/manage-dashboard/board/layout/perses — create a board from a Perses Dashboard
// (the request body, YAML or JSON) in the caller's current data source. The panels that
// map are created; the rest are reported by the preview route.

async function POSTHandler(request: Request) {
	const [bad, text] = await readPersesBody(request);
	if (bad) return bad;
	return importPersesDashboard(text);
}

export const POST = withRouteAccess("dashboard.create", withAudit(POSTHandler), { requireDbConfig: true });
