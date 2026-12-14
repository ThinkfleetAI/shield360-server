import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import {
	ensureOrganisationPolicy,
	environmentOf,
	getEnvironmentOverrides,
	saveEnvironmentOverrides,
} from "@/lib/platform/collector/enforcement-store";
import { type EnforcementSettings, effectiveSettings, enforcementView } from "@/lib/platform/collector/enforcement-settings";
import { auditEnforcementChange, canChangeEnforcement, readSettingsBody } from "@/lib/platform/collector/enforcement-routes";
import asaw from "@/utils/asaw";
// SHIELD: change control — freeze, change comment and approval.
import { gateEnforcementChange } from "@/lib/platform/change-control/enforcement";
import { readObjectBody } from "@/lib/platform/change-control/routes";

export const dynamic = "force-dynamic";

// SHIELD: central policy — the current environment's overrides of its
// organisation's enforcement policy.
//
//   GET     { databaseConfigId, environment, databaseName, project, overrides,
//             organisationSettings, effective, view, updatedAt, canEdit }
//   PUT     { overrides }  only the keys this environment overrides; replaces them
//   DELETE  removes every override: the environment follows the organisation
//
// The environment is always the caller's current one (project and
// environment in the header), never one named in the request, and it must
// belong to the caller's current organisation. Permissions as for the
// organisation policy.

type Scope = {
	userId: string;
	organisationId: string;
	databaseConfigId: string;
	environment: string;
	databaseName: string;
	project: { id: string; name: string };
};

async function scopeOf(request: Request): Promise<[Response, null] | [null, Scope]> {
	const m = getMessage();
	const principal = await currentPrincipal(request);
	if (!principal?.organisationId) return [Response.json({ err: m.CENTRAL_POLICY_NO_ORGANISATION }, { status: 403 }), null];
	const [denied, session] = await requireCollectorSession();
	if (denied) return [denied, null];
	const config = await environmentOf(session.databaseConfigId);
	if (!config?.project) return [Response.json({ err: m.CENTRAL_POLICY_NO_ENVIRONMENT_ORGANISATION }, { status: 404 }), null];
	if (config.project.organisationId !== principal.organisationId) {
		return [Response.json({ err: m.CENTRAL_POLICY_WRONG_ORGANISATION }, { status: 403 }), null];
	}
	return [
		null,
		{
			userId: session.userId,
			organisationId: config.project.organisationId,
			databaseConfigId: config.id,
			environment: config.environment,
			databaseName: config.name,
			project: { id: config.project.id, name: config.project.name },
		},
	];
}

async function view(request: Request, scope: Scope) {
	const [organisation, { overrides, updatedAt }, canEdit] = await Promise.all([
		ensureOrganisationPolicy(scope.organisationId),
		getEnvironmentOverrides(scope.databaseConfigId),
		canChangeEnforcement(request),
	]);
	const effective = effectiveSettings(organisation.settings, overrides);
	return {
		databaseConfigId: scope.databaseConfigId,
		environment: scope.environment,
		databaseName: scope.databaseName,
		project: scope.project,
		overrides,
		organisationSettings: organisation.settings,
		effective,
		view: enforcementView(effective),
		updatedAt: updatedAt?.toISOString() ?? null,
		canEdit,
	};
}

async function GETHandler(request: Request) {
	const [denied, scope] = await scopeOf(request);
	if (denied) return denied;
	const [err, body] = await asaw(view(request, scope));
	if (err || !body) return Response.json({ err: getMessage().CENTRAL_POLICY_LOAD_FAILED }, { status: 500 });
	return Response.json(body);
}

async function write(request: Request, scope: Scope, overrides: EnforcementSettings, action: string, requestBody: unknown = {}) {
	const m = getMessage();
	// SHIELD: change control — a freeze stops it, a required comment must be
	// there, and with approval required it waits for a second person.
	const principal = await currentPrincipal(request);
	if (!principal) return Response.json({ err: m.UNAUTHORIZED_USER }, { status: 401 });
	const target = { type: "enforcement_override" as const, databaseConfigId: scope.databaseConfigId, projectId: scope.project.id, title: `${scope.project.name} / ${scope.environment}` };
	const [gateErr, gate] = await asaw(gateEnforcementChange({ principal, organisationId: scope.organisationId, body: requestBody, target, next: overrides }));
	if (gateErr || !gate) return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	if ("response" in gate) return gate.response;
	const [beforeErr, before] = await asaw(getEnvironmentOverrides(scope.databaseConfigId));
	if (beforeErr || !before) return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	const [err] = await asaw(saveEnvironmentOverrides(scope.organisationId, scope.databaseConfigId, overrides, scope.userId, { comment: gate.comment }));
	if (err) return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	await auditEnforcementChange(
		action,
		{ type: "enforcement_policy_override", id: scope.databaseConfigId },
		before.overrides,
		overrides,
		{ organisationId: scope.organisationId, tenantId: scope.databaseConfigId, projectId: scope.project.id, environment: scope.environment }
	);
	const [viewErr, body] = await asaw(view(request, scope));
	if (viewErr || !body) return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	return Response.json(body);
}

async function PUTHandler(request: Request) {
	const [denied, scope] = await scopeOf(request);
	if (denied) return denied;
	const [bad, overrides, requestBody] = await readSettingsBody(request, "overrides", false);
	if (bad) return bad;
	return write(request, scope, overrides, "compliance.enforcement_policy.override.update", requestBody);
}

async function DELETEHandler(request: Request) {
	const [denied, scope] = await scopeOf(request);
	if (denied) return denied;
	// SHIELD: change control — a DELETE may carry a change comment (JSON); no body is none.
	let requestBody: unknown = {};
	if ((request.headers.get("content-type") || "").toLowerCase().includes("json")) {
		const [bad, body] = await readObjectBody(request);
		if (bad) return bad;
		requestBody = body;
	}
	return write(request, scope, {}, "compliance.enforcement_policy.override.delete", requestBody);
}

export const GET = withRouteAccess("policies.read", GETHandler);
export const PUT = withRouteAccess("policies.manage", withRouteAccess("collector.policy", withAudit(PUTHandler)));
export const DELETE = withRouteAccess("policies.manage", withRouteAccess("collector.policy", withAudit(DELETEHandler)));
