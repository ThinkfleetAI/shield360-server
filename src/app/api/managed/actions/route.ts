import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { createActionRequest, listActions } from "@/lib/managed/actions";
import { ACTION_KINDS, ACTION_STATUSES, parseActionRequest } from "@/lib/managed/actions-policy";
import { managedCaller, managedFailure, providerAuthorOf } from "@/lib/managed/route";
import { currentGrantTier } from "@/lib/managed/targets";
import { tierMayPropose, tierMayRunPlaybooks } from "@/lib/managed/tiers";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { allowsOrganisationWide } from "@/lib/rbac/permissions";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: managed tiers — customer-approved actions.
//
// GET  /api/managed/actions?status=pending&finding=<id>
//   The actions the provider asked for or took under a playbook, newest
//   first: what, why, impact, how to undo, and what happened. Read by the
//   organisation and by the provider's staff. Says what the caller may do.
// POST /api/managed/actions
//   { findingId, kind, params, reason, impact?, databaseConfigId?,
//     durationMinutes? } — a provider's staff member, under a current Guard
//   or Guard+ grant, asks the organisation to approve an action. Nothing
//   runs: the organisation approves it (./[id]/approve) or it lapses in 72
//   hours. Malformed JSON and bad fields are 400.

async function GETHandler(request: Request) {
	const [denied, caller] = await managedCaller(request);
	if (denied) return denied;
	const url = new URL(request.url);
	const status = url.searchParams.get("status");
	const finding = url.searchParams.get("finding");
	try {
		const [actions, grant] = await Promise.all([
			listActions(caller.organisationId, {
				status: status && (ACTION_STATUSES as readonly string[]).includes(status) ? status : null,
				findingId: finding && /^[A-Za-z0-9_-]{1,64}$/.test(finding) ? finding : null,
			}),
			currentGrantTier(caller.organisationId),
		]);
		const provider = !!caller.provider && !caller.provider.ended;
		const tier = grant?.tier ?? null;
		return Response.json({
			data: {
				actions,
				kinds: ACTION_KINDS,
				tier,
				canPropose: provider && !!tier && tierMayPropose(tier),
				canTrigger: provider && !!tier && tierMayRunPlaybooks(tier),
				canApprove: !caller.provider && allowsOrganisationWide(caller, "managed_actions.approve"),
			},
		});
	} catch (err) {
		return managedFailure(err, "Managed actions could not be listed");
	}
}

async function POSTHandler(request: Request) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [parseErr, input] = parseActionRequest(parsed.data);
	if (parseErr || !input) return Response.json({ err: parseErr }, { status: 400 });
	const [denied, caller] = await managedCaller(request);
	if (denied) return denied;
	// The permission alone is not enough: an owner's "everything" covers it, and a request is only ever a provider's.
	const [notProvider, author] = await providerAuthorOf(caller, m.MANAGED_ACTION_PROVIDER_ONLY);
	if (notProvider) return notProvider;
	try {
		const grant = await currentGrantTier(caller.organisationId);
		if (!grant || grant.providerKey !== author.providerKey || !tierMayPropose(grant.tier)) return Response.json({ err: m.MANAGED_ACTION_TIER_REQUIRED }, { status: 403 });
		const action = await createActionRequest(caller.organisationId, { ...author, grantId: author.grantId ?? grant.id }, input);
		return Response.json({ data: action }, { status: 201 });
	} catch (err) {
		return managedFailure(err, "Managed action could not be requested");
	}
}

export const GET = withRouteAccess("managed_actions.read", GETHandler, { organisationWide: true });
export const POST = withRouteAccess("managed_actions.propose", POSTHandler, { organisationWide: true });
