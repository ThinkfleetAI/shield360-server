import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { canChangeEnforcement } from "@/lib/platform/collector/enforcement-routes";
import { checkChange } from "@/lib/platform/change-control/settings";
import { CHANGE_COMMENT_FIELD } from "@/lib/platform/change-control/types";
import { type OpenShellScope, openShellScopeOf } from "@/lib/platform/openshell/routes";
import { getOpenShellTarget, listDeliveries, saveOpenShellTarget, translateEnvironment } from "@/lib/platform/openshell/store";
import { type TargetError, parseOpenShellTarget } from "@/lib/platform/openshell/target";
import asaw from "@/utils/asaw";

export const dynamic = "force-dynamic";

// SHIELD: OpenShell enforcement — the current environment's OpenShell target.
//
//   GET  { databaseConfigId, environment, project, target, canEdit,
//          preview: { yaml, policyHash, translatorVersion, report, summary, source },
//          deliveries }
//   PUT  { target: { enabled?, delivery?, sandboxes?, gateway? }, changeComment?, databaseConfigId? }
//
// The environment is the caller's current one and must be in their current
// organisation; a body naming another (databaseConfigId) is refused with 403.
// The preview is what the environment's collectors are sent: the enforcement
// policy as applied, so a change waiting for approval is not in it. What the
// policy says is changed on Compliance → Policies, under change control; this
// route changes only where it is delivered, and a change freeze or a required
// comment applies to that too.

async function view(request: Request, scope: OpenShellScope) {
	const [target, env, deliveries, canEdit] = await Promise.all([
		getOpenShellTarget(scope.databaseConfigId),
		translateEnvironment(scope.databaseConfigId),
		listDeliveries(scope.databaseConfigId),
		canChangeEnforcement(request),
	]);
	const { updatedAt, ...settings } = target;
	return {
		databaseConfigId: scope.databaseConfigId,
		environment: scope.environment,
		project: scope.project,
		target: settings,
		updatedAt: updatedAt?.toISOString() ?? null,
		canEdit,
		preview: {
			yaml: env.translation.yaml,
			policyHash: env.policyHash,
			translatorVersion: env.translation.translatorVersion,
			report: env.translation.report,
			summary: env.translation.summary,
			source: env.source,
		},
		deliveries,
	};
}

async function GETHandler(request: Request) {
	const [denied, scope] = await openShellScopeOf(request);
	if (denied) return denied;
	const [err, body] = await asaw(view(request, scope));
	if (err || !body) return Response.json({ err: getMessage().OPENSHELL_LOAD_FAILED }, { status: 500 });
	return Response.json(body);
}

function targetErrorMessage(error: TargetError): string {
	const m = getMessage();
	return m.OPENSHELL_TARGET_ERRORS[error] ?? m.MALFORMED_INPUTS;
}

async function PUTHandler(request: Request) {
	const m = getMessage();
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	}
	if (!body || typeof body !== "object" || Array.isArray(body)) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	const input = body as Record<string, unknown>;
	const [denied, scope] = await openShellScopeOf(request, input.databaseConfigId);
	if (denied) return denied;

	const [loadErr, current] = await asaw(getOpenShellTarget(scope.databaseConfigId));
	if (loadErr || !current) return Response.json({ err: m.OPENSHELL_LOAD_FAILED }, { status: 500 });
	const { updatedAt: _updatedAt, ...before } = current;
	const parsed = parseOpenShellTarget(input.target, before);
	if (!parsed.ok) return Response.json({ err: targetErrorMessage(parsed.error), code: parsed.error }, { status: 400 });

	// A freeze stops delivery changes as it stops policy changes; a required comment is required here too.
	const [stopped, context] = await checkChange(scope.organisationId, scope.userId, input[CHANGE_COMMENT_FIELD]);
	if (stopped) return stopped;

	const [saveErr] = await asaw(saveOpenShellTarget(scope.databaseConfigId, parsed.target, scope.userId));
	if (saveErr) return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	const changes = Object.fromEntries(
		(Object.keys(parsed.target) as (keyof typeof parsed.target)[])
			.filter((key) => JSON.stringify(before[key]) !== JSON.stringify(parsed.target[key]))
			.map((key) => [key, { before: before[key], after: parsed.target[key] }])
	);
	if (Object.keys(changes).length) {
		await recordAuditEvent({
			action: "compliance.openshell.target.update",
			category: "change",
			targetType: "openshell_target",
			targetId: scope.databaseConfigId,
			metadata: { organisationId: scope.organisationId, tenantId: scope.databaseConfigId, projectId: scope.project.id, environment: scope.environment, comment: context.comment, changes },
		}).catch(() => undefined);
	}
	const [viewErr, out] = await asaw(view(request, scope));
	if (viewErr || !out) return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	return Response.json(out);
}

export const GET = withRouteAccess("policies.read", GETHandler);
export const PUT = withRouteAccess("policies.manage", withRouteAccess("collector.policy", withAudit(PUTHandler)));
