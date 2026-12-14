import getMessage from "@/constants/messages";
import { opsAudit } from "@/lib/ops/audit";
import { customerOverview, reissueConnection, setCustomerStatus } from "@/lib/ops/customers";
import { opsFailure, opsJsonBody, opsRouteId } from "@/lib/ops/http";
import { opsStaff } from "@/lib/ops/staff";

export const dynamic = "force-dynamic";

// SHIELD: operator console.
//
// GET   /api/ops/customers/[id]
//   One customer's overview from its relay's latest snapshot: relay and
//   telemetry health, the work-done funnel, scores, findings, actions,
//   playbooks, report months and what was sent back. Provider staff with MFA.
// PATCH /api/ops/customers/[id] { status: "active" | "disabled" } | { reissue: true }
//   Admins only: disable (its batches are refused and nothing is delivered),
//   enable, or issue a new connection string (its pinned key is forgotten).

type Context = { params: Promise<Record<string, string>> };

export async function GET(request: Request, context: Context) {
	const m = getMessage();
	const [denied] = await opsStaff(request);
	if (denied) return denied;
	const id = await opsRouteId(context);
	if (!id) return Response.json({ err: m.OPS_ERRORS.not_found }, { status: 404 });
	try {
		const overview = await customerOverview(id);
		if (!overview) return Response.json({ err: m.OPS_ERRORS.not_found }, { status: 404 });
		return Response.json({ data: overview });
	} catch (err) {
		return opsFailure(err, "Operator customer could not be read");
	}
}

export async function PATCH(request: Request, context: Context) {
	const m = getMessage();
	const [denied, staff] = await opsStaff(request, { admin: true });
	if (denied) return denied;
	const id = await opsRouteId(context);
	if (!id) return Response.json({ err: m.OPS_ERRORS.not_found }, { status: 404 });
	const [bad, body] = await opsJsonBody(request);
	if (bad) return bad;
	try {
		if (body.reissue === true) {
			const issued = await reissueConnection(id);
			await opsAudit(staff, "ops.customer.reissue", { customerId: id }, { enrolExpiresAt: issued.enrolExpiresAt }, "success", request);
			return Response.json({ data: issued }, { headers: { "Cache-Control": "no-store" } });
		}
		if (body.status === "active" || body.status === "disabled") {
			await setCustomerStatus(id, body.status);
			await opsAudit(staff, body.status === "disabled" ? "ops.customer.disable" : "ops.customer.enable", { customerId: id }, {}, "success", request);
			return Response.json({ data: { id, status: body.status } });
		}
		return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	} catch (err) {
		return opsFailure(err, "Operator customer could not be changed");
	}
}
