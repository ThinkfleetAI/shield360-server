import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { handleCreateCap, handleListControls } from "@/lib/ingest-controls/server";

export const dynamic = "force-dynamic";

// SHIELD: ingest caps — GET lists the environment's caps and label rules; POST adds a cap.
async function GETHandler(request: Request) {
	return handleListControls(request);
}

async function POSTHandler(request: Request) {
	return handleCreateCap(request);
}

export const GET = withRouteAccess("observability.read", GETHandler);
export const POST = withRouteAccess("spam_filters.manage", withAudit(POSTHandler));
