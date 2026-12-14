import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import {
	ensureOrganisationPolicy,
	environmentsWithOverrides,
	saveOrganisationPolicy,
} from "@/lib/platform/collector/enforcement-store";
import { DEFAULT_ENFORCEMENT_SETTINGS } from "@/lib/platform/collector/enforcement-settings";
import { auditEnforcementChange, canChangeEnforcement, readSettingsBody } from "@/lib/platform/collector/enforcement-routes";
import asaw from "@/utils/asaw";
// SHIELD: change control — freeze, change comment and approval.
import { gateEnforcementChange } from "@/lib/platform/change-control/enforcement";

export const dynamic = "force-dynamic";

// SHIELD: central policy — the organisation's enforcement policy, which the
// browser extension, the AI proxy and coding-agent hooks enforce in every
// environment that does not override a setting.
//
//   GET  { organisationId, settings, defaults, updatedAt, canEdit, environments }
//   PUT  { settings }  the complete policy (every required key); replaces it
//
// `settings` is the flat map described in enforcement-settings.ts. Reading
// needs View agent policies; changing needs Manage agent policies and Change
// what is collected (the permission these settings needed before). The
// organisation is always the caller's current one, never one named in the
// request.

async function organisationOf(request: Request): Promise<[Response, null] | [null, string]> {
	const principal = await currentPrincipal(request);
	if (!principal?.organisationId) {
		return [Response.json({ err: getMessage().CENTRAL_POLICY_NO_ORGANISATION }, { status: 403 }), null];
	}
	return [null, principal.organisationId];
}

async function view(request: Request, organisationId: string) {
	const [record, environments, canEdit] = await Promise.all([
		ensureOrganisationPolicy(organisationId),
		environmentsWithOverrides(organisationId),
		canChangeEnforcement(request),
	]);
	return {
		organisationId,
		settings: record.settings,
		defaults: DEFAULT_ENFORCEMENT_SETTINGS,
		updatedAt: record.updatedAt?.toISOString() ?? null,
		canEdit,
		environments,
	};
}

async function GETHandler(request: Request) {
	const [denied, organisationId] = await organisationOf(request);
	if (denied) return denied;
	const [err, body] = await asaw(view(request, organisationId));
	if (err || !body) return Response.json({ err: getMessage().CENTRAL_POLICY_LOAD_FAILED }, { status: 500 });
	return Response.json(body);
}

async function PUTHandler(request: Request) {
	const m = getMessage();
	const [denied, organisationId] = await organisationOf(request);
	if (denied) return denied;
	const [bad, settings, requestBody] = await readSettingsBody(request, "settings", true);
	if (bad) return bad;
	const principal = await currentPrincipal(request);
	if (!principal) return Response.json({ err: m.UNAUTHORIZED_USER }, { status: 401 });
	// SHIELD: change control — a freeze stops it, a required comment must be
	// there, and with approval required it waits for a second person.
	const [gateErr, gate] = await asaw(gateEnforcementChange({ principal, organisationId, body: requestBody, target: { type: "enforcement_policy" }, next: settings }));
	if (gateErr || !gate) return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	if ("response" in gate) return gate.response;
	const [beforeErr, before] = await asaw(ensureOrganisationPolicy(organisationId));
	if (beforeErr || !before) return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	const [err] = await asaw(saveOrganisationPolicy(organisationId, settings, principal.userId, { comment: gate.comment }));
	if (err) return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	await auditEnforcementChange(
		"compliance.enforcement_policy.update",
		{ type: "enforcement_policy", id: organisationId },
		before.settings,
		settings,
		{ organisationId }
	);
	const [viewErr, body] = await asaw(view(request, organisationId));
	if (viewErr || !body) return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	return Response.json(body);
}

// SHIELD: project roles — the organisation's policy and every environment of
// it are organisation-wide, so only the organisation role counts here.
export const GET = withRouteAccess("policies.read", GETHandler, { organisationWide: true });
export const PUT = withRouteAccess(
	"policies.manage",
	withRouteAccess("collector.policy", withAudit(PUTHandler), { organisationWide: true }),
	{ organisationWide: true }
);
