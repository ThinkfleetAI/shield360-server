import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { readChargebackJson, withChargebackCaller } from "@/lib/platform/finance/chargeback/route";
import { addMapping } from "@/lib/platform/finance/chargeback/store";

export const dynamic = "force-dynamic";

// SHIELD: chargeback — POST /api/finance/chargeback/mappings
// { costCentreId, kind: department | team | project | api_key, value }.
// A thing mapped elsewhere moves to this cost centre.

async function POSTHandler(request: Request) {
	const [bad, body] = await readChargebackJson(request);
	if (bad) return bad;
	return withChargebackCaller(request, (caller) => addMapping(caller, body), 201);
}

export const POST = withRouteAccess("costs.manage", withAudit(POSTHandler), { organisationWide: true });
