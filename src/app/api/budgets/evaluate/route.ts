import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { withBudgetCaller } from "@/lib/budgets/route";
import { evaluateNow } from "@/lib/budgets/service";

export const dynamic = "force-dynamic";

// POST /api/budgets/evaluate — measure the caller's budgets now instead of
// at the next hourly run, raising any alert they have crossed.

async function POSTHandler(request: Request) {
	return withBudgetCaller(request, (caller) => evaluateNow(caller));
}

export const POST = withRouteAccess("budgets.manage", withAudit(POSTHandler));
