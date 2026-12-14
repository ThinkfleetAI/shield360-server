import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { handleCreate, handleList } from "@/lib/query-dashboards/server";

export const dynamic = "force-dynamic";

// SHIELD: query dashboards — GET lists a workspace's dashboards (?workspace=);
// POST creates one, or the workspace's starter ({ starter: true }). The
// workspace, environment and definition are checked in lib/query-dashboards/server.ts.

async function GETHandler(request: Request) {
	return handleList(request);
}

async function POSTHandler(request: Request) {
	return handleCreate(request);
}

export const GET = withRouteAccess("dashboard.read", GETHandler);
export const POST = withRouteAccess("dashboard.create", withAudit(POSTHandler));
