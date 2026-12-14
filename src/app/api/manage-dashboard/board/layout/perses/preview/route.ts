import { withRouteAccess } from "@/lib/access/route-access";
import { previewPersesDashboard, readPersesBody } from "@/lib/platform/manage-dashboard/perses-service";

export const dynamic = "force-dynamic";

// SHIELD: dashboards as code.
// POST /api/manage-dashboard/board/layout/perses/preview — a Perses Dashboard (the request
// body): each panel as what it imports as, or why it cannot. Nothing is saved.

async function POSTHandler(request: Request) {
	const [bad, text] = await readPersesBody(request);
	if (bad) return bad;
	return previewPersesDashboard(text);
}

export const POST = withRouteAccess("dashboard.create", POSTHandler, { requireDbConfig: true });
