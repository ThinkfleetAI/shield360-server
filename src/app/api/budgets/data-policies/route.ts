import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { readJsonBody, withBudgetCaller } from "@/lib/budgets/route";
import { createDataPolicy, listDataPolicies } from "@/lib/budgets/data-policy-service";

export const dynamic = "force-dynamic";

async function GETHandler(request: Request) {
	return withBudgetCaller(request, (caller) => listDataPolicies(caller));
}

async function POSTHandler(request: Request) {
	const [bad, body] = await readJsonBody(request);
	if (bad) return bad;
	return withBudgetCaller(request, (caller) => createDataPolicy(caller, body), 201);
}

export const GET = withRouteAccess("budgets.read", GETHandler);
export const POST = withRouteAccess("budgets.manage", withAudit(POSTHandler));
