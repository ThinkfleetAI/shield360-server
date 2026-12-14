import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { readJsonBody, routeId, withBudgetCaller } from "@/lib/budgets/route";
import { deleteBudget, updateBudget } from "@/lib/budgets/service";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// PATCH  /api/budgets/[id] — change a budget. Changing what it is on, its
//        period or its basis starts its measurements and alerts afresh.
// DELETE /api/budgets/[id] — remove it. Alerts it raised stay in the inbox.

async function PATCHHandler(request: Request, context: { params: Record<string, string> }) {
	const [bad, body] = await readJsonBody(request);
	if (bad) return bad;
	const id = await routeId(context);
	return withBudgetCaller(request, (caller) => updateBudget(caller, id, body));
}

async function DELETEHandler(request: Request, context: { params: Record<string, string> }) {
	const id = await routeId(context);
	return withBudgetCaller(request, async (caller) => {
		await deleteBudget(caller, id);
		return { id };
	});
}

export const PATCH = withResolvedParams(withRouteAccess("budgets.manage", withAudit(PATCHHandler)));
export const DELETE = withResolvedParams(withRouteAccess("budgets.manage", withAudit(DELETEHandler)));
