import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { handleAi } from "@/lib/migration/server";

export const dynamic = "force-dynamic";

// SHIELD: migration — the AI analyst translates the queries the rules could
// not map, on demand and within the analyst's budgets; each answer is
// validated by the query engine and marked for review.
async function POSTHandler(request: Request) {
	return handleAi(request);
}

export const POST = withRouteAccess("dashboard.create", withAudit(POSTHandler));
