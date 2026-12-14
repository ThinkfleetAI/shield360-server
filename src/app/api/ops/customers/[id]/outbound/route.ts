import getMessage from "@/constants/messages";
import { opsAudit } from "@/lib/ops/audit";
import { opsFailure, opsJsonBody, opsRouteId } from "@/lib/ops/http";
import { createOutbound, isInboundType } from "@/lib/ops/outbound";
import { opsStaff } from "@/lib/ops/staff";

export const dynamic = "force-dynamic";

// SHIELD: operator console — POST /api/ops/customers/[id]/outbound
//   { type: "finding" | "action" | "playbook_trigger" | "reply", body: {…} }
//
// Send something back to a customer: a managed finding, a proposed action
// (Guard and up), a trigger of a playbook it pre-approved (Guard+), or a
// reply on one of its findings. Checked with the customer's own parsers,
// signed with the console key and queued for its relay's next post; the
// customer's install checks it all again and applies it through its own
// managed code (an action waits for the customer's approval). Audited.

type Context = { params: Promise<Record<string, string>> };

export async function POST(request: Request, context: Context) {
	const m = getMessage();
	const [denied, staff] = await opsStaff(request);
	if (denied) return denied;
	const id = await opsRouteId(context);
	if (!id) return Response.json({ err: m.OPS_ERRORS.not_found }, { status: 404 });
	const [bad, body] = await opsJsonBody(request);
	if (bad) return bad;
	if (!isInboundType(body.type)) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	try {
		const created = await createOutbound(staff, id, body.type, body.body);
		const kind = created.body.kind ?? created.body.severity ?? null;
		await opsAudit(staff, `ops.outbound.${body.type}`, { customerId: id, targetType: "ops_outbound", targetId: created.id }, { customerId: id, ...(kind ? { kind: String(kind) } : {}) }, "success", request);
		return Response.json({ data: created }, { status: 201 });
	} catch (err) {
		return opsFailure(err, "Operator message could not be queued");
	}
}
