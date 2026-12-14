import { opsFailure } from "@/lib/ops/http";
import { listQueue } from "@/lib/ops/queue";
import { opsStaff } from "@/lib/ops/staff";

export const dynamic = "force-dynamic";

// SHIELD: operator console — GET /api/ops/queue?customerId&severity&kind&assignee=me|none&status=open|closed
//
// Every customer's open alerts, incidents, findings and pending actions, in
// working order (overdue first, then soonest due, then most severe), with the
// counts by severity, kind and customer for the filters. Built only from what
// customers' relays sent. Provider staff with MFA only.

const ID = /^[A-Za-z0-9_-]{1,64}$/;

export async function GET(request: Request) {
	const [denied, staff] = await opsStaff(request);
	if (denied) return denied;
	const params = new URL(request.url).searchParams;
	const customerId = params.get("customerId");
	const assignee = params.get("assignee");
	try {
		const data = await listQueue(
			{
				customerId: customerId && ID.test(customerId) ? customerId : null,
				severity: params.get("severity"),
				kind: params.get("kind"),
				assignee: assignee === "me" || assignee === "none" ? assignee : null,
				status: params.get("status") === "closed" ? "closed" : "open",
			},
			staff.userId
		);
		return Response.json({ data: { ...data, viewer: { name: staff.name, admin: staff.admin } } });
	} catch (err) {
		return opsFailure(err, "Operator queue could not be read");
	}
}
