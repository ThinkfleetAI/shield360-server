import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { undoExecuted } from "@/lib/managed/actions";
import { managedCaller, managedFailure, managedRouteId, optionalJsonBody } from "@/lib/managed/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: managed tiers — POST /api/managed/actions/[id]/undo
//
// The organisation undoes an action that ran (approved, or under a
// playbook): exactly what it changed is put back, through the same code path,
// as the caller, who must hold that path's permission in the action's
// environment. Audited. Refused to a provider's staff.

type Context = { params?: Record<string, string> | Promise<Record<string, string>> };

async function POSTHandler(request: Request, context: Context) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const id = await managedRouteId(context);
	if (!id) return Response.json({ err: m.MANAGED_ACTION_NOT_FOUND }, { status: 404 });
	const [badBody] = await optionalJsonBody(request);
	if (badBody) return badBody;
	const [denied, caller] = await managedCaller(request);
	if (denied) return denied;
	if (caller.provider) return Response.json({ err: m.MANAGED_ACTION_ORGANISATION_ONLY }, { status: 403 });
	try {
		const action = await undoExecuted(caller.organisationId, id, caller.userId, { request });
		return Response.json({ data: action });
	} catch (err) {
		return managedFailure(err, "Managed action could not be undone");
	}
}

export const POST = withResolvedParams(withRouteAccess("managed_actions.approve", POSTHandler, { organisationWide: true }));
