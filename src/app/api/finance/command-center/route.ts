import { withRouteAccess } from "@/lib/access/route-access";
import { budgetError } from "@/lib/budgets/route";
import { budgetCaller } from "@/lib/budgets/scope";
import { financeCommandCenter } from "@/lib/platform/command-center/finance";
import { allows, allowsOrganisationWide, currentPrincipal } from "@/lib/rbac/permissions";

export const dynamic = "force-dynamic";

// SHIELD: business command centers — GET /api/finance/command-center.
//
// The Finance workspace's home in one read: cloud, code, AI and per-project
// cost, what needs attention and the top cost drivers, for the caller's own
// organisation, project and database config (none is taken from the
// request). Per-project figures need costs.read across the organisation. What
// the person may change is worked out here; every change goes through its own
// route, which checks again.

const NO_STORE = { "Cache-Control": "private, no-store" };

async function GETHandler(request: Request) {
	try {
		const caller = await budgetCaller(request);
		const principal = await currentPrincipal(request);
		const permissions = principal?.permissions ?? new Set<string>();
		// An Auditor reads; nothing they hold changes anything, and the screen says so.
		const readOnly = !!principal?.auditor;
		const data = await financeCommandCenter(caller, {
			canReadBudgets: allows(permissions, "budgets.read"),
			canManageBudgets: !readOnly && allows(permissions, "budgets.manage"),
			canManageCosts: !readOnly && allows(permissions, "costs.manage"),
			organisationWide: !!principal && allowsOrganisationWide(principal, "costs.read"),
		});
		return Response.json({ data }, { headers: NO_STORE });
	} catch (err) {
		return budgetError(err);
	}
}

export const GET = withRouteAccess("costs.read", GETHandler, { requireDbConfig: true });
