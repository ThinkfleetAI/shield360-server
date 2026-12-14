import { withRouteAccess } from "@/lib/access/route-access";
import { withBudgetCaller } from "@/lib/budgets/route";
import { budgetOptions } from "@/lib/budgets/service";

export const dynamic = "force-dynamic";

// GET /api/budgets/options — what a budget can be set on in the caller's
// project (the teams, people, tools, models and API keys with spend in the
// last 30 days) and who in the organisation can own one. For the budget form.

async function GETHandler(request: Request) {
	return withBudgetCaller(request, (caller) => budgetOptions(caller));
}

export const GET = withRouteAccess("budgets.manage", GETHandler);
