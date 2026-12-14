import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { readChargebackJson, withChargebackCaller } from "@/lib/platform/finance/chargeback/route";
import { createCostCentre } from "@/lib/platform/finance/chargeback/store";

export const dynamic = "force-dynamic";

// SHIELD: chargeback — POST /api/finance/chargeback/cost-centres { name, code, ownerUserId? }.

async function POSTHandler(request: Request) {
	const [bad, body] = await readChargebackJson(request);
	if (bad) return bad;
	return withChargebackCaller(request, (caller) => createCostCentre(caller, body), 201);
}

export const POST = withRouteAccess("costs.manage", withAudit(POSTHandler), { organisationWide: true });
