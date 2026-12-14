import getMessage from "@/constants/messages";
import { BudgetError, budgetCaller, type BudgetCaller } from "@/lib/budgets/scope";
import { consoleLog } from "@/utils/log";

// What every Budgets route does around its own work: place the caller (their
// organisation, project and config), turn a BudgetError into its status, and
// never let an unexpected error's text reach the response.
//
// Authorisation is not here: each route wraps its handler in
// withRouteAccess("budgets.read" | "budgets.manage", …) so the check is
// visible in the route itself and covered by the catalog test.

const NO_STORE = { "Cache-Control": "private, no-store" };

export function budgetError(err: unknown): Response {
	if (err instanceof BudgetError) return Response.json({ err: err.message }, { status: err.status });
	consoleLog(`Budgets request failed: ${err instanceof Error ? err.message.slice(0, 300) : "error"}`);
	return Response.json({ err: getMessage().BUDGET_REQUEST_FAILED }, { status: 500 });
}

export async function withBudgetCaller(request: Request, work: (caller: BudgetCaller) => Promise<unknown>, status = 200): Promise<Response> {
	try {
		const caller = await budgetCaller(request);
		return Response.json({ data: await work(caller) }, { status, headers: NO_STORE });
	} catch (err) {
		return budgetError(err);
	}
}

/** The request body as JSON, or a 400 saying it is not. */
export async function readJsonBody(request: Request): Promise<[Response | null, unknown]> {
	try {
		return [null, await request.json()];
	} catch {
		return [Response.json({ err: getMessage().BUDGET_INVALID_JSON }, { status: 400 }), null];
	}
}

/** The `id` route param, from Next's context (a value or a promise of one). */
export async function routeId(context: { params?: Record<string, string> | Promise<Record<string, string>> }): Promise<string | undefined> {
	const params = await context?.params;
	return params?.id;
}
