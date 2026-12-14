import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { readChargebackJson, withChargebackCaller } from "@/lib/platform/finance/chargeback/route";
import { loadChargeback, setChargebackMode } from "@/lib/platform/finance/chargeback/store";

export const dynamic = "force-dynamic";

// SHIELD: chargeback.
// GET   /api/finance/chargeback — cost centres with their mappings, allocation
//       rules, projects, and whether statements are showback or chargeback.
// PATCH /api/finance/chargeback — { mode: showback | chargeback }.

async function GETHandler(request: Request) {
	return withChargebackCaller(request, (caller) => loadChargeback(caller));
}

async function PATCHHandler(request: Request) {
	const [bad, body] = await readChargebackJson(request);
	if (bad) return bad;
	return withChargebackCaller(request, (caller) => setChargebackMode(caller, body));
}

export const GET = withRouteAccess("costs.read", GETHandler, { organisationWide: true });
export const PATCH = withRouteAccess("costs.manage", withAudit(PATCHHandler), { organisationWide: true });
