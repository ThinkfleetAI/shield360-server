import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { deleteRevenue, revenueForMonth, setRevenue } from "@/lib/platform/end-customers/revenue";
import { badRequest, readJsonObject, withCustomerCaller } from "@/lib/platform/end-customers/route";
import { amountOf, currencyOf, customerKeyOf, monthKey, monthOf } from "@/lib/platform/end-customers/shared";

export const dynamic = "force-dynamic";

// SHIELD: cost per end customer — revenue per customer per month, for margin.
//   GET    ?month=YYYY-MM                         the month's rows (default: this month)
//   PUT    { customer, month, amount, currency? } set one by hand
//   DELETE { customer, month }                    remove one
// Always the caller's own environment; never one named in the body.

async function GETHandler(request: Request) {
	const url = new URL(request.url);
	const given = url.searchParams.get("month");
	const month = given === null ? monthKey(new Date()) : monthOf(given);
	if (!month) return Response.json({ err: getMessage().END_CUSTOMERS_INVALID_MONTH }, { status: 400 });
	return withCustomerCaller(request, async (caller) => ({ month, rows: await revenueForMonth(caller.databaseConfigId, month) }));
}

async function PUTHandler(request: Request) {
	const [bad, body] = await readJsonObject(request);
	if (bad) return bad;
	return withCustomerCaller(request, async (caller) => {
		const m = getMessage();
		const customerId = customerKeyOf(body.customer);
		if (!customerId) throw badRequest(m.END_CUSTOMERS_INVALID_CUSTOMER);
		const month = monthOf(body.month);
		if (!month) throw badRequest(m.END_CUSTOMERS_INVALID_MONTH);
		const amount = amountOf(body.amount);
		if (amount === null) throw badRequest(m.END_CUSTOMERS_INVALID_AMOUNT);
		const currency = currencyOf(body.currency);
		if (!currency) throw badRequest(m.END_CUSTOMERS_INVALID_CURRENCY);
		await setRevenue(caller.databaseConfigId, { customerId, month, amount, currency }, "manual", caller.userId);
		return { customer: customerId, month, amount, currency };
	});
}

async function DELETEHandler(request: Request) {
	const [bad, body] = await readJsonObject(request);
	if (bad) return bad;
	return withCustomerCaller(request, async (caller) => {
		const m = getMessage();
		const customerId = customerKeyOf(body.customer);
		if (!customerId) throw badRequest(m.END_CUSTOMERS_INVALID_CUSTOMER);
		const month = monthOf(body.month);
		if (!month) throw badRequest(m.END_CUSTOMERS_INVALID_MONTH);
		return { removed: await deleteRevenue(caller.databaseConfigId, customerId, month) };
	});
}

export const GET = withRouteAccess("costs.read", GETHandler);
export const PUT = withRouteAccess("costs.manage", withAudit(PUTHandler));
export const DELETE = withRouteAccess("costs.manage", withAudit(DELETEHandler));
