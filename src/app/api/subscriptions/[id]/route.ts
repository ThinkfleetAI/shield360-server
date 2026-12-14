import getMessage from "@/constants/messages";
import { withAudit } from "@/lib/audit/route";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import {
	SubscriptionInput,
	deleteSubscription,
	updateSubscription,
	validateSubscription,
} from "@/lib/platform/collector/subscriptions";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

async function PUTHandler(request: Request, context: { params: { id: string } }) {
	const m = getMessage();
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;

	let body: SubscriptionInput;
	try {
		body = (await request.json()) as SubscriptionInput;
	} catch {
		return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	}

	const problem = validateSubscription(body);
	if (problem) return Response.json({ err: problem }, { status: 400 });

	const updated = await updateSubscription(
		session.databaseConfigId,
		context.params.id,
		body
	);
	if (!updated) {
		return Response.json({ err: m.OPERATION_FAILED }, { status: 404 });
	}
	return Response.json({ updated: true });
}

// Deleting a subscription releases its seats with it. The usage stays; it
// simply stops being reported as covered, which is the honest outcome.
async function DELETEHandler(
	_request: Request,
	context: { params: { id: string } }
) {
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	const deleted = await deleteSubscription(
		session.databaseConfigId,
		context.params.id
	);
	if (!deleted) {
		return Response.json({ err: getMessage().OPERATION_FAILED }, { status: 404 });
	}
	return Response.json({ deleted: true });
}

export const PUT = withResolvedParams(withAudit(
	withCurrentOrganisationPermission("costs.manage", PUTHandler)
));
export const DELETE = withResolvedParams(withAudit(
	withCurrentOrganisationPermission("costs.manage", DELETEHandler)
));
