import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { approveAction } from "@/lib/managed/actions";
import { parseDecision } from "@/lib/managed/actions-policy";
import { managedCaller, managedFailure, managedRouteId, optionalJsonBody } from "@/lib/managed/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: managed tiers — POST /api/managed/actions/[id]/approve { note? }
//
// The organisation approves what its provider asked for: the server runs it
// now, as the approver, through the console's own code path for it
// (lib/managed/executors.ts), with the provider recorded as the requester.
// The approver must also hold that path's own permission in the action's
// environment (403 otherwise, nothing runs). A lapsed or already decided
// request is 409. A provider's staff never reach this: the request guard
// refuses it, and so does this route.

type Context = { params?: Record<string, string> | Promise<Record<string, string>> };

async function POSTHandler(request: Request, context: Context) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const id = await managedRouteId(context);
	if (!id) return Response.json({ err: m.MANAGED_ACTION_NOT_FOUND }, { status: 404 });
	const [badBody, body] = await optionalJsonBody(request);
	if (badBody) return badBody;
	const [parseErr, decision] = parseDecision(body);
	if (parseErr || !decision) return Response.json({ err: parseErr }, { status: 400 });
	const [denied, caller] = await managedCaller(request);
	if (denied) return denied;
	if (caller.provider) return Response.json({ err: m.MANAGED_ACTION_ORGANISATION_ONLY }, { status: 403 });
	try {
		const action = await approveAction(caller.organisationId, id, caller.userId, decision.note, { request });
		return Response.json({ data: action });
	} catch (err) {
		return managedFailure(err, "Managed action could not be approved");
	}
}

export const POST = withResolvedParams(withRouteAccess("managed_actions.approve", POSTHandler, { organisationWide: true }));
