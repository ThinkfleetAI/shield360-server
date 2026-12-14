import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { readJsonBody, routeId, withBudgetCaller } from "@/lib/budgets/route";
import { decideOverride } from "@/lib/budgets/enforcement/service";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: budget enforcement — PATCH /api/budgets/overrides/[id]
// { decision: approve | deny | revoke | cancel, minutes?, note?, everyone? }.
// Approving, denying and revoking need budgets.manage, checked in the service
// on the caller's own role, and never on one's own request; cancelling is the
// requester's, while it is pending. Each decision is audited.

async function PATCHHandler(request: Request, context: { params: Record<string, string> }) {
	const [bad, body] = await readJsonBody(request);
	if (bad) return bad;
	const id = await routeId(context);
	return withBudgetCaller(request, (caller) => decideOverride(caller, id, body));
}

export const PATCH = withResolvedParams(withRouteAccess("budgets.read", withAudit(PATCHHandler)));
