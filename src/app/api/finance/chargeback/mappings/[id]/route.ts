import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { paramId, withChargebackCaller } from "@/lib/platform/finance/chargeback/route";
import { deleteMapping } from "@/lib/platform/finance/chargeback/store";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: chargeback — DELETE /api/finance/chargeback/mappings/[id].

async function DELETEHandler(request: Request, context: { params: Record<string, string> }) {
	const id = await paramId(context);
	return withChargebackCaller(request, (caller) => deleteMapping(caller, id));
}

export const DELETE = withResolvedParams(withRouteAccess("costs.manage", withAudit(DELETEHandler), { organisationWide: true }));
