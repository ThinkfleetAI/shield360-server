import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { parsePlaybookTrigger, PLAYBOOK_TEMPLATES, type PlaybookTemplate } from "@/lib/managed/actions-policy";
import { triggerPlaybook } from "@/lib/managed/playbooks";
import { managedCaller, managedFailure, managedRouteId, providerAuthorOf } from "@/lib/managed/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { withResolvedParams } from "@/lib/next/route-params";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: managed tiers — POST /api/managed/playbooks/[id]/trigger
//   { params, reason, findingId?, durationMinutes? }
//
// A Guard+ provider's staff member triggers a playbook the organisation
// pre-approved. It runs at once, as the admin who pre-approved it, only
// inside the playbook's limits (400 otherwise), is undone on its own at the
// playbook's longest duration, and the organisation is alerted. Nobody but a
// provider under a current Guard+ grant may trigger one.

type Context = { params?: Record<string, string> | Promise<Record<string, string>> };

async function POSTHandler(request: Request, context: Context) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const id = await managedRouteId(context);
	if (!id) return Response.json({ err: m.MANAGED_PLAYBOOK_NOT_FOUND }, { status: 404 });
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [denied, caller] = await managedCaller(request);
	if (denied) return denied;
	const [notProvider, author] = await providerAuthorOf(caller, m.MANAGED_ACTION_PROVIDER_ONLY);
	if (notProvider) return notProvider;
	try {
		const prisma = (await import("@/lib/prisma")).default;
		const playbook = await prisma.managedPlaybook.findFirst({ where: { id, organisationId: caller.organisationId }, select: { template: true } });
		if (!playbook || !(PLAYBOOK_TEMPLATES as readonly string[]).includes(playbook.template)) return Response.json({ err: m.MANAGED_PLAYBOOK_NOT_FOUND }, { status: 404 });
		const [parseErr, input] = parsePlaybookTrigger(parsed.data, playbook.template as PlaybookTemplate);
		if (parseErr || !input) return Response.json({ err: parseErr }, { status: 400 });
		const action = await triggerPlaybook(caller.organisationId, id, author, input, { request });
		return Response.json({ data: action }, { status: action.status === "executed" ? 201 : 200 });
	} catch (err) {
		return managedFailure(err, "Managed playbook could not be triggered");
	}
}

export const POST = withResolvedParams(withRouteAccess("managed_actions.propose", POSTHandler, { organisationWide: true }));
