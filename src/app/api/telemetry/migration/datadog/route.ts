import { withRouteAccess } from "@/lib/access/route-access";
import { handlePull } from "@/lib/migration/server";

export const dynamic = "force-dynamic";

// SHIELD: migration — reads dashboards, monitors and SLOs from a Datadog
// account with keys used for this request only (never stored or logged), and
// translates them for a preview. Nothing is saved.
async function POSTHandler(request: Request) {
	return handlePull(request);
}

export const POST = withRouteAccess("dashboard.read", POSTHandler);
