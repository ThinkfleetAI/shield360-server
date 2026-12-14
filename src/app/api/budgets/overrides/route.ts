import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { readJsonBody, withBudgetCaller } from "@/lib/budgets/route";
import { listOverrides, requestOverride } from "@/lib/budgets/enforcement/service";

export const dynamic = "force-dynamic";

// SHIELD: budget enforcement — overrides.
// GET  /api/budgets/overrides — requests of the last 30 days: one's own, or
//      every one for an approver (budgets.manage).
// POST /api/budgets/overrides — { budgetId, reason, minutes, person? }: ask
//      to lift a budget's warn, throttle or block for a while. Anyone who can
//      see budgets may ask; the approvers are alerted.

async function GETHandler(request: Request) {
	return withBudgetCaller(request, (caller) => listOverrides(caller));
}

async function POSTHandler(request: Request) {
	const [bad, body] = await readJsonBody(request);
	if (bad) return bad;
	return withBudgetCaller(request, (caller) => requestOverride(caller, body), 201);
}

export const GET = withRouteAccess("budgets.read", GETHandler);
export const POST = withRouteAccess("budgets.read", withAudit(POSTHandler));
