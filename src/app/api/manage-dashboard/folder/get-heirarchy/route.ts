import { getHeirarchy } from "@/lib/platform/manage-dashboard/heirarchy";
import { isDemoRequest } from "@/lib/demo/read-only";
import { isDemoHiddenDashboard } from "@/lib/demo/hidden-dashboards";
// SHIELD: dashboard permissions (withRouteAccess also applies the module gate).
import { withRouteAccess } from "@/lib/access/route-access";

async function moduleGatedGET(request: Request) {
	// SHIELD: demo — the boards the demo has no telemetry for are left out of its list.
	const res = await getHeirarchy((await isDemoRequest(request)) ? { exclude: isDemoHiddenDashboard } : undefined);
	return Response.json(res);
}

// SHIELD: product modules — the module gate (lib/modules/enforcement.ts).
export const GET = withRouteAccess("dashboard.read", moduleGatedGET);
