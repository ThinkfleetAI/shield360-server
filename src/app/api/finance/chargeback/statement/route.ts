import { withRouteAccess } from "@/lib/access/route-access";
import { withChargebackCaller } from "@/lib/platform/finance/chargeback/route";
import { chargebackStatement } from "@/lib/platform/finance/chargeback/statement";

export const dynamic = "force-dynamic";

// SHIELD: chargeback — GET /api/finance/chargeback/statement?month=YYYY-MM:
// the month's ledger total for every environment of the organisation, split
// between cost centres with the working, and the unallocated remainder.

async function GETHandler(request: Request) {
	const month = new URL(request.url).searchParams.get("month") ?? "";
	return withChargebackCaller(request, (caller) => chargebackStatement(caller, month));
}

export const GET = withRouteAccess("costs.read", GETHandler, { organisationWide: true });
