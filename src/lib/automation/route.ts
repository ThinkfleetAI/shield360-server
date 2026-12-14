import { alertError } from "@/lib/alerts/route";
import { automationScope, type AutomationScope } from "@/lib/automation/store";

// SHIELD: automation workflows — what every workflow route does around its
// own work: place the caller in their organisation, project and environment
// (never from the request), and turn an error into its status. The route's
// own withRouteAccess check runs first.

const NO_STORE = { "Cache-Control": "private, no-store" };

export async function withAutomationScope(request: Request, work: (scope: AutomationScope) => Promise<unknown>, status = 200): Promise<Response> {
	try {
		const scope = await automationScope(request);
		return Response.json({ data: await work(scope) }, { status, headers: NO_STORE });
	} catch (err) {
		return alertError(err);
	}
}
