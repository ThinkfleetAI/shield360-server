import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { handleCreateLabelRule } from "@/lib/ingest-controls/server";

export const dynamic = "force-dynamic";

// SHIELD: ingest caps — "drop this label": an attribute taken off telemetry as it enters.
async function POSTHandler(request: Request) {
	return handleCreateLabelRule(request);
}

export const POST = withRouteAccess("spam_filters.manage", withAudit(POSTHandler));
