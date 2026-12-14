import getMessage from "@/constants/messages";
import { opsAudit } from "@/lib/ops/audit";
import { createCustomer, listCustomers, parseCustomerInput } from "@/lib/ops/customers";
import { opsFailure, opsJsonBody } from "@/lib/ops/http";
import { opsStaff } from "@/lib/ops/staff";

export const dynamic = "force-dynamic";

// SHIELD: operator console.
//
// GET  /api/ops/customers
//   Every customer: tier, whether its relay is enrolled and reporting, and
//   what is open for it. Provider staff with MFA.
// POST /api/ops/customers { name, licenseId?, deploymentId? }
//   Add a customer (admins only). The answer carries the connection string to
//   hand to the customer's admin, once; it is never shown again (a new one
//   can be issued). Audited without the string.

export async function GET(request: Request) {
	const [denied, staff] = await opsStaff(request);
	if (denied) return denied;
	try {
		return Response.json({ data: { customers: await listCustomers(), viewer: { name: staff.name, admin: staff.admin } } });
	} catch (err) {
		return opsFailure(err, "Operator customers could not be listed");
	}
}

export async function POST(request: Request) {
	const m = getMessage();
	const [denied, staff] = await opsStaff(request, { admin: true });
	if (denied) return denied;
	const [bad, body] = await opsJsonBody(request);
	if (bad) return bad;
	const input = parseCustomerInput(body);
	if (!input) return Response.json({ err: m.OPS_CUSTOMER_INVALID }, { status: 400 });
	try {
		const created = await createCustomer(input, staff.userId);
		await opsAudit(staff, "ops.customer.create", { customerId: created.id }, { selfHosted: !!input.licenseId, enrolExpiresAt: created.enrolExpiresAt }, "success", request);
		return Response.json({ data: created }, { status: 201, headers: { "Cache-Control": "no-store" } });
	} catch (err) {
		return opsFailure(err, "Operator customer could not be created");
	}
}
