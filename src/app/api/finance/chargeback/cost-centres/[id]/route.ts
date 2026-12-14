import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { paramId, readChargebackJson, withChargebackCaller } from "@/lib/platform/finance/chargeback/route";
import { deleteCostCentre, updateCostCentre } from "@/lib/platform/finance/chargeback/store";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: chargeback — PATCH (name, code, owner) and DELETE a cost centre.
// Deleting removes its mappings and its place in allocation rules.

async function PATCHHandler(request: Request, context: { params: Record<string, string> }) {
	const [bad, body] = await readChargebackJson(request);
	if (bad) return bad;
	const id = await paramId(context);
	return withChargebackCaller(request, (caller) => updateCostCentre(caller, id, body));
}

async function DELETEHandler(request: Request, context: { params: Record<string, string> }) {
	const id = await paramId(context);
	return withChargebackCaller(request, (caller) => deleteCostCentre(caller, id));
}

export const PATCH = withResolvedParams(withRouteAccess("costs.manage", withAudit(PATCHHandler), { organisationWide: true }));
export const DELETE = withResolvedParams(withRouteAccess("costs.manage", withAudit(DELETEHandler), { organisationWide: true }));
