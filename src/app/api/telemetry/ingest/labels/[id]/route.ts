import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { handleDeleteLabelRule } from "@/lib/ingest-controls/server";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: ingest caps — remove one label rule of the caller's environment.
async function DELETEHandler(request: Request, context: { params: { id: string } }) {
	const id = context.params.id;
	return handleDeleteLabelRule(request, id);
}

export const DELETE = withResolvedParams(withRouteAccess("spam_filters.manage", withAudit(DELETEHandler)));
