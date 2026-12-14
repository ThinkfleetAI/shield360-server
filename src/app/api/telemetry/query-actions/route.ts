import { withRouteAccess } from "@/lib/access/route-access";
import { allows, currentPrincipal } from "@/lib/rbac/permissions";

// SHIELD: query actions — which actions on the current query the caller may
// take, for the filter bar and the detail panel to show or explain. For
// presentation only: the routes that act check the same permissions again.

async function GETHandler(request: Request) {
	const principal = await currentPrincipal(request);
	const grants = principal?.permissions ?? [];
	return Response.json({
		createAlertRule: allows(grants, "alerts.manage"),
		createDashboard: allows(grants, "dashboard.create"),
		updateDashboard: allows(grants, "dashboard.update"),
	});
}

export const GET = withRouteAccess("observability.read", GETHandler);
