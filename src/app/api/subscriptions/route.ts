import getMessage from "@/constants/messages";
import { withAudit } from "@/lib/audit/route";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import {
	SubscriptionInput,
	createSubscription,
	listSubscriptions,
	validateSubscription,
} from "@/lib/platform/collector/subscriptions";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";

export const dynamic = "force-dynamic";

// The paid AI plans this organisation holds. Without them the platform can
// report what was consumed but not what it cost.

async function GETHandler() {
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	return Response.json(await listSubscriptions(session.databaseConfigId));
}

async function POSTHandler(request: Request) {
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

	const subscription = await createSubscription(
		session.databaseConfigId,
		body,
		session.userId
	);
	return Response.json({ subscription });
}

export const GET = withCurrentOrganisationPermission("costs.read", GETHandler);
export const POST = withAudit(
	withCurrentOrganisationPermission("costs.manage", POSTHandler)
);
