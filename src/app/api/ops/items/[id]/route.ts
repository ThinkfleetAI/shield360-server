import getMessage from "@/constants/messages";
import { opsAudit } from "@/lib/ops/audit";
import { opsFailure, opsJsonBody, opsRouteId } from "@/lib/ops/http";
import { assignItem } from "@/lib/ops/queue";
import { opsStaff } from "@/lib/ops/staff";

export const dynamic = "force-dynamic";

// SHIELD: operator console — PATCH /api/ops/items/[id] { assign: "me" | null }
//
// Take a queue item, or hand it back. Audited.

type Context = { params: Promise<Record<string, string>> };

export async function PATCH(request: Request, context: Context) {
	const m = getMessage();
	const [denied, staff] = await opsStaff(request);
	if (denied) return denied;
	const id = await opsRouteId(context);
	if (!id) return Response.json({ err: m.OPS_ERRORS.not_found }, { status: 404 });
	const [bad, body] = await opsJsonBody(request);
	if (bad) return bad;
	if (body.assign !== "me" && body.assign !== null) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	try {
		const assignee = body.assign === "me" ? { userId: staff.userId, name: staff.name } : null;
		if (!(await assignItem(id, assignee))) return Response.json({ err: m.OPS_ERRORS.not_found }, { status: 404 });
		await opsAudit(staff, assignee ? "ops.item.assign" : "ops.item.unassign", { targetType: "ops_item", targetId: id }, {}, "success", request);
		return Response.json({ data: { id, assigneeName: assignee?.name ?? null } });
	} catch (err) {
		return opsFailure(err, "Operator queue item could not be assigned");
	}
}
