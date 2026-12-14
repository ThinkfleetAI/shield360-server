import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { readJsonBody, withBudgetCaller } from "@/lib/budgets/route";
import { createBudget, listBudgets } from "@/lib/budgets/service";

export const dynamic = "force-dynamic";

// GET  /api/budgets — the budgets of the caller's project and environment,
//      with what each has spent and its forecast from the last run.
// POST /api/budgets — add one. It measures the caller's current project and
//      database config; neither is taken from the body.

async function GETHandler(request: Request) {
	return withBudgetCaller(request, (caller) => listBudgets(caller));
}

async function POSTHandler(request: Request) {
	const [bad, body] = await readJsonBody(request);
	if (bad) return bad;
	return withBudgetCaller(request, (caller) => createBudget(caller, body), 201);
}

export const GET = withRouteAccess("budgets.read", GETHandler);
export const POST = withRouteAccess("budgets.manage", withAudit(POSTHandler));
