import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { parseWindow } from "@/lib/platform/collector/queries";
import { collectorReadError, collectorRequestContext } from "@/lib/platform/collector/read-context";
import { readCustomerDetail } from "@/lib/platform/end-customers/costs";
import { customerKeyOf } from "@/lib/platform/end-customers/shared";

export const dynamic = "force-dynamic";

// SHIELD: POST /api/costs/customers/detail { timeLimit, customer } — one
// customer's cost by app and model. `customer` "" is the untagged calls.

async function POSTHandler(request: Request) {
	const context = await collectorRequestContext(request);
	if (context.denied) return context.denied;
	const raw = (context.body as { customer?: unknown })?.customer;
	const customer = raw === "" ? "" : customerKeyOf(raw);
	if (customer === null) return Response.json({ err: getMessage().END_CUSTOMERS_INVALID_CUSTOMER }, { status: 400 });
	const [rangeErr, window] = parseWindow(context.body);
	if (rangeErr || !window) return Response.json({ err: rangeErr }, { status: 400 });
	try {
		return Response.json({ data: await readCustomerDetail(context.tenantId!, window, customer) });
	} catch (err) {
		return collectorReadError(err);
	}
}

export const POST = withRouteAccess("costs.read", POSTHandler, { requireDbConfig: true });
