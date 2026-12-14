import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { handleDeleteCap, handleUpdateCap } from "@/lib/ingest-controls/server";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: ingest caps — change or remove one cap of the caller's environment.
async function PUTHandler(request: Request, context: { params: { id: string } }) {
	const id = context.params.id;
	return handleUpdateCap(request, id);
}

async function DELETEHandler(request: Request, context: { params: { id: string } }) {
	const id = context.params.id;
	return handleDeleteCap(request, id);
}

export const PUT = withResolvedParams(withRouteAccess("spam_filters.manage", withAudit(PUTHandler)));
export const DELETE = withResolvedParams(withRouteAccess("spam_filters.manage", withAudit(DELETEHandler)));
