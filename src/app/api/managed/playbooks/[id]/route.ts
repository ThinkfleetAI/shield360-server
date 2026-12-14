import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { revokePlaybook } from "@/lib/managed/playbooks";
import { managedCaller, managedFailure, managedRouteId } from "@/lib/managed/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: managed tiers — DELETE /api/managed/playbooks/[id]
//
// The organisation revokes a playbook now: the provider can no longer trigger
// it. What it already did stays, each action with its own undo. Audited.
// Refused to a provider's staff.

type Context = { params?: Record<string, string> | Promise<Record<string, string>> };

async function DELETEHandler(request: Request, context: Context) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const id = await managedRouteId(context);
	if (!id) return Response.json({ err: m.MANAGED_PLAYBOOK_NOT_FOUND }, { status: 404 });
	const [denied, caller] = await managedCaller(request);
	if (denied) return denied;
	if (caller.provider) return Response.json({ err: m.MANAGED_ACTION_ORGANISATION_ONLY }, { status: 403 });
	try {
		const playbook = await revokePlaybook(caller.organisationId, id, caller.userId);
		return Response.json({ data: playbook });
	} catch (err) {
		return managedFailure(err, "Managed playbook could not be revoked");
	}
}

export const DELETE = withResolvedParams(withRouteAccess("managed_actions.approve", DELETEHandler, { organisationWide: true }));
