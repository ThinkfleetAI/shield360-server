import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { readChargebackJson, withChargebackCaller } from "@/lib/platform/finance/chargeback/route";
import { createRule } from "@/lib/platform/finance/chargeback/store";

export const dynamic = "force-dynamic";

// SHIELD: chargeback — POST /api/finance/chargeback/rules
// { name, projectId?, method: even | usage | fixed, targets: [{ costCentreId, percent? }], enabled? }.

async function POSTHandler(request: Request) {
	const [bad, body] = await readChargebackJson(request);
	if (bad) return bad;
	return withChargebackCaller(request, (caller) => createRule(caller, body), 201);
}

export const POST = withRouteAccess("costs.manage", withAudit(POSTHandler), { organisationWide: true });
