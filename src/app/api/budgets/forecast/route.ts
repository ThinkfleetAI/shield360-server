import { withRouteAccess } from "@/lib/access/route-access";
import { withBudgetCaller } from "@/lib/budgets/route";
import { projectForecast } from "@/lib/budgets/service";

export const dynamic = "force-dynamic";

// GET /api/budgets/forecast — the caller's whole project this month: spent
// so far and the month-end forecast, on both bases, with the method and the
// expected cost of each remaining day. Read live, not from the last run.

async function GETHandler(request: Request) {
	return withBudgetCaller(request, (caller) => projectForecast(caller));
}

export const GET = withRouteAccess("budgets.read", GETHandler);
