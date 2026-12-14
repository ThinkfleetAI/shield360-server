import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { ACTION_MAX_DURATION_MINUTES, PLAYBOOK_DEFAULT_DURATION_MINUTES, PLAYBOOK_TEMPLATES, parsePlaybookInput } from "@/lib/managed/actions-policy";
import { createPlaybook, listPlaybooks } from "@/lib/managed/playbooks";
import { managedCaller, managedFailure } from "@/lib/managed/route";
import { currentGrantTier } from "@/lib/managed/targets";
import { tierMayRunPlaybooks } from "@/lib/managed/tiers";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { allowsOrganisationWide } from "@/lib/rbac/permissions";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: managed tiers — playbooks the organisation pre-approves.
//
// GET  /api/managed/playbooks
//   The organisation's playbooks (active first), the templates, its
//   environments by name (never connection details) and what the caller may
//   do. Read by the organisation and the provider's staff.
// POST /api/managed/playbooks
//   { template, databaseConfigId, name?, maxDurationMinutes?, routes?, apps?,
//     layer? } — pre-approve a playbook for the current Guard+ provider in one
//   environment (409 when the grant is not Guard+). Audited.

async function GETHandler(request: Request) {
	const [denied, caller] = await managedCaller(request);
	if (denied) return denied;
	try {
		const prisma = (await import("@/lib/prisma")).default;
		const [playbooks, grant, configs] = await Promise.all([
			listPlaybooks(caller.organisationId),
			currentGrantTier(caller.organisationId),
			prisma.databaseConfig.findMany({
				where: { project: { organisationId: caller.organisationId } },
				select: { id: true, environment: true, project: { select: { name: true } } },
				orderBy: { createdAt: "asc" },
				take: 100,
			}),
		]);
		const guardPlus = !!grant && tierMayRunPlaybooks(grant.tier);
		return Response.json({
			data: {
				playbooks,
				templates: PLAYBOOK_TEMPLATES,
				environments: configs.map((c) => ({ id: c.id, name: [c.project?.name, c.environment].filter(Boolean).join(" / ") || c.id })),
				tier: grant?.tier ?? null,
				defaultDurationMinutes: PLAYBOOK_DEFAULT_DURATION_MINUTES,
				maxDurationMinutes: ACTION_MAX_DURATION_MINUTES,
				canManage: guardPlus && !caller.provider && allowsOrganisationWide(caller, "managed_actions.approve"),
				canTrigger: guardPlus && !!caller.provider && !caller.provider.ended,
			},
		});
	} catch (err) {
		return managedFailure(err, "Managed playbooks could not be listed");
	}
}

async function POSTHandler(request: Request) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [parseErr, input] = parsePlaybookInput(parsed.data);
	if (parseErr || !input) return Response.json({ err: parseErr }, { status: 400 });
	const [denied, caller] = await managedCaller(request);
	if (denied) return denied;
	if (caller.provider) return Response.json({ err: m.MANAGED_ACTION_ORGANISATION_ONLY }, { status: 403 });
	try {
		const playbook = await createPlaybook(caller.organisationId, caller.userId, input);
		return Response.json({ data: playbook }, { status: 201 });
	} catch (err) {
		return managedFailure(err, "Managed playbook could not be created");
	}
}

export const GET = withRouteAccess("managed_actions.read", GETHandler, { organisationWide: true });
export const POST = withRouteAccess("managed_actions.approve", POSTHandler, { organisationWide: true });
