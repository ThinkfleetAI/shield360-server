import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { readChargebackJson, withChargebackCaller } from "@/lib/platform/finance/chargeback/route";
import { importMappings } from "@/lib/platform/finance/chargeback/store";

export const dynamic = "force-dynamic";

// SHIELD: chargeback — POST /api/finance/chargeback/mappings/import
// { csv, dryRun? }: `kind,value,cost_centre_code[,cost_centre_name]`. All or
// nothing; the answer lists every line refused.

async function POSTHandler(request: Request) {
	const [bad, body] = await readChargebackJson(request);
	if (bad) return bad;
	return withChargebackCaller(request, (caller) => importMappings(caller, body));
}

export const POST = withRouteAccess("costs.manage", withAudit(POSTHandler), { organisationWide: true });
