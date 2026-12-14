import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { readJsonBody, routeId, withBudgetCaller } from "@/lib/budgets/route";
import { deleteDataPolicy, updateDataPolicy } from "@/lib/budgets/data-policy-service";
import { BudgetError } from "@/lib/budgets/scope";

export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<Record<string, string>> };

async function PUTHandler(request: Request, context: RouteContext) {
	const id = await routeId(context);
	if (!id) return Response.json({ err: "Missing id." }, { status: 400 });
	const [bad, body] = await readJsonBody(request);
	if (bad) return bad;
	return withBudgetCaller(request, (caller) => updateDataPolicy(caller, id, body));
}

async function DELETEHandler(request: Request, context: RouteContext) {
	const id = await routeId(context);
	if (!id) return Response.json({ err: "Missing id." }, { status: 400 });
	return withBudgetCaller(request, async (caller) => {
		await deleteDataPolicy(caller, id);
		return { deleted: true };
	});
}

export const PUT = withRouteAccess("budgets.manage", withAudit(PUTHandler));
export const DELETE = withRouteAccess("budgets.manage", withAudit(DELETEHandler));
