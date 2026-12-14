import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { setRevenue } from "@/lib/platform/end-customers/revenue";
import { badRequest, readJsonObject, withCustomerCaller } from "@/lib/platform/end-customers/route";
import { parseRevenueCsv } from "@/lib/platform/end-customers/shared";

export const dynamic = "force-dynamic";

// SHIELD: POST /api/costs/customers/revenue/import { csv } — revenue rows
// from CSV (customer, month, amount, optional currency) into the caller's
// environment. Any bad row refuses the whole import and names its line.

const MAX_CSV_LENGTH = 1_000_000;

async function POSTHandler(request: Request) {
	const [bad, body] = await readJsonObject(request);
	if (bad) return bad;
	return withCustomerCaller(request, async (caller) => {
		const m = getMessage();
		if (typeof body.csv !== "string" || !body.csv.trim() || body.csv.length > MAX_CSV_LENGTH) throw badRequest(m.END_CUSTOMERS_CSV_EMPTY);
		const parsed = parseRevenueCsv(body.csv);
		if (!parsed.ok) throw badRequest(m.END_CUSTOMERS_CSV_INVALID(parsed.line, parsed.problem));
		for (const row of parsed.rows) await setRevenue(caller.databaseConfigId, row, "csv", caller.userId);
		return { imported: parsed.rows.length };
	});
}

export const POST = withRouteAccess("costs.manage", withAudit(POSTHandler));
