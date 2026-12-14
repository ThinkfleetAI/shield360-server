import { withRouteAccess } from "@/lib/access/route-access";
import { withBudgetCaller } from "@/lib/budgets/route";
import { overrideContext } from "@/lib/budgets/enforcement/service";

export const dynamic = "force-dynamic";

// SHIELD: budget enforcement — GET /api/budgets/overrides/context?budget=<id>:
// what the override request page shows — the budget, who owns it, and any
// request of the caller's already open or in force.

async function GETHandler(request: Request) {
	const budgetId = new URL(request.url).searchParams.get("budget");
	return withBudgetCaller(request, (caller) => overrideContext(caller, budgetId));
}

export const GET = withRouteAccess("budgets.read", GETHandler);
