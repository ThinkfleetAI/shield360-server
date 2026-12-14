import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { readJsonBody, withBudgetCaller } from "@/lib/budgets/route";
import { setBudgetTimeZone } from "@/lib/budgets/service";

export const dynamic = "force-dynamic";

// PATCH /api/budgets/settings — { timeZone }: the IANA zone the
// organisation's budget months and quarters follow.

async function PATCHHandler(request: Request) {
	const [bad, body] = await readJsonBody(request);
	if (bad) return bad;
	return withBudgetCaller(request, (caller) => setBudgetTimeZone(caller, body));
}

// SHIELD: project roles — the zone is the organisation's, so only the
// organisation role counts here.
export const PATCH = withRouteAccess("budgets.manage", withAudit(PATCHHandler), { organisationWide: true });
