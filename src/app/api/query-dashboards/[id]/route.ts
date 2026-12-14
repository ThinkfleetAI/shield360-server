import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { handleDelete, handleGet, handleUpdate } from "@/lib/query-dashboards/server";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: query dashboards — one dashboard of the caller's environment and
// workspace (?workspace= or the body's workspace): read it, save it (with the
// version it was based on), delete it.

async function GETHandler(request: Request, context: { params: { id: string } }) {
	return handleGet(request, context.params.id);
}

async function PUTHandler(request: Request, context: { params: { id: string } }) {
	return handleUpdate(request, context.params.id);
}

async function DELETEHandler(request: Request, context: { params: { id: string } }) {
	return handleDelete(request, context.params.id);
}

export const GET = withResolvedParams(withRouteAccess("dashboard.read", GETHandler));
export const PUT = withResolvedParams(withRouteAccess("dashboard.update", withAudit(PUTHandler)));
export const DELETE = withResolvedParams(withRouteAccess("dashboard.delete", withAudit(DELETEHandler)));
