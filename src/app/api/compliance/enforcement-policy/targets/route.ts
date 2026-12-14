import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { auditEnforcementChange, canChangeEnforcement, settingsErrorMessage } from "@/lib/platform/collector/enforcement-routes";
import {
	directoryGroups,
	getTargetOverrides,
	listTargets,
	saveTarget,
	scimGroupOf,
	targetIdOf,
} from "@/lib/platform/collector/enforcement-target-store";
import {
	type TargetKind,
	MAX_TARGETS,
	TARGETABLE_SCALARS,
	isTargetKind,
	parseTargetSettings,
	targetPersonKey,
} from "@/lib/platform/collector/enforcement-targets";
import type { EnforcementSettings } from "@/lib/platform/collector/enforcement-settings";
import asaw from "@/utils/asaw";
// SHIELD: change control — freeze, change comment and approval.
import { gateEnforcementChange } from "@/lib/platform/change-control/enforcement";

export const dynamic = "force-dynamic";

// SHIELD: policy targeting — the enforcement policy for directory groups and
// named people of the caller's current organisation.
//
//   GET     { targets, groups, targetableScalars, maxTargets, canEdit }
//   PUT     { kind, key, overrides }  one target's settings; replaces them
//   DELETE  { kind, key }             removes the target
//
// `kind` is "group" (key: a SCIM group id of this organisation) or "person"
// (key: an account name or e-mail address). `overrides` holds only the keys
// the target sets, and only keys that may be targeted (enforcement-targets.ts).
// The organisation is always the caller's current one. Reading needs View
// agent policies; changing needs Manage agent policies and Change what is
// collected, as for the organisation policy.

async function organisationOf(request: Request): Promise<[Response, null] | [null, string]> {
	const principal = await currentPrincipal(request);
	if (!principal?.organisationId) {
		return [Response.json({ err: getMessage().CENTRAL_POLICY_NO_ORGANISATION }, { status: 403 }), null];
	}
	return [null, principal.organisationId];
}

async function view(request: Request, organisationId: string) {
	const [targets, groups, canEdit] = await Promise.all([listTargets(organisationId), directoryGroups(organisationId), canChangeEnforcement(request)]);
	const known = new Set(groups.map((g) => g.id));
	return {
		targets: targets.map((t) => ({
			kind: t.kind,
			key: t.targetKey,
			label: t.label,
			overrides: t.overrides,
			updatedAt: t.updatedAt?.toISOString() ?? null,
			// A group target whose group has left the directory applies to nobody.
			missing: t.kind === "group" && !known.has(t.targetKey),
		})),
		groups,
		targetableScalars: TARGETABLE_SCALARS,
		maxTargets: MAX_TARGETS,
		canEdit,
	};
}

async function GETHandler(request: Request) {
	const [denied, organisationId] = await organisationOf(request);
	if (denied) return denied;
	const [err, body] = await asaw(view(request, organisationId));
	if (err || !body) return Response.json({ err: getMessage().ENFORCEMENT_TARGET_LOAD_FAILED }, { status: 500 });
	return Response.json(body);
}

type Target = { kind: TargetKind; key: string; label: string };

/** The target a body names, checked against the organisation: a 400 or 404 response otherwise. */
async function targetOf(organisationId: string, body: Record<string, unknown>): Promise<[Response, null] | [null, Target]> {
	const m = getMessage();
	if (!isTargetKind(body.kind)) return [Response.json({ err: m.ENFORCEMENT_TARGET_INVALID_KIND }, { status: 400 }), null];
	if (typeof body.key !== "string") return [Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 }), null];
	if (body.kind === "group") {
		const id = body.key.trim();
		if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return [Response.json({ err: m.ENFORCEMENT_TARGET_GROUP_NOT_FOUND }, { status: 404 }), null];
		const group = await scimGroupOf(organisationId, id);
		if (!group) return [Response.json({ err: m.ENFORCEMENT_TARGET_GROUP_NOT_FOUND }, { status: 404 }), null];
		return [null, { kind: "group", key: group.id, label: group.displayName }];
	}
	const key = targetPersonKey(body.key);
	if (!key) return [Response.json({ err: m.ENFORCEMENT_TARGET_INVALID_PERSON }, { status: 400 }), null];
	return [null, { kind: "person", key, label: body.key.trim() }];
}

async function readBody(request: Request): Promise<[Response, null] | [null, Record<string, unknown>]> {
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return [Response.json({ err: getMessage().MALFORMED_INPUTS }, { status: 400 }), null];
	}
	if (!body || typeof body !== "object" || Array.isArray(body)) return [Response.json({ err: getMessage().MALFORMED_INPUTS }, { status: 400 }), null];
	return [null, body as Record<string, unknown>];
}

async function write(request: Request, organisationId: string, target: Target, overrides: EnforcementSettings, action: string, requestBody: Record<string, unknown>) {
	const m = getMessage();
	const principal = await currentPrincipal(request);
	if (!principal) return Response.json({ err: m.UNAUTHORIZED_USER }, { status: 401 });
	const [beforeErr, before] = await asaw(getTargetOverrides(organisationId, target.kind, target.key));
	if (beforeErr || !before) return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	// A new target counts against the limit; changing or removing one does not.
	if (!Object.keys(before.overrides).length && Object.keys(overrides).length) {
		const [countErr, existing] = await asaw(listTargets(organisationId));
		if (countErr || !existing) return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
		if (existing.length >= MAX_TARGETS) return Response.json({ err: m.ENFORCEMENT_TARGET_TOO_MANY(MAX_TARGETS) }, { status: 400 });
	}
	// SHIELD: change control — a freeze stops it, a required comment must be
	// there, and with approval required it waits for a second person.
	const [gateErr, gate] = await asaw(
		gateEnforcementChange({
			principal,
			organisationId,
			body: requestBody,
			target: { type: "enforcement_target", kind: target.kind, targetKey: target.key, title: target.label },
			next: overrides,
		})
	);
	if (gateErr || !gate) return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	if ("response" in gate) return gate.response;
	const [err] = await asaw(
		saveTarget({ organisationId, kind: target.kind, targetKey: target.key, label: target.label, overrides, userId: principal.userId }, { comment: gate.comment })
	);
	if (err) return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	await auditEnforcementChange(action, { type: "enforcement_target", id: targetIdOf(target.kind, target.key) }, before.overrides, overrides, {
		organisationId,
		kind: target.kind,
	});
	const [viewErr, body] = await asaw(view(request, organisationId));
	if (viewErr || !body) return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	return Response.json(body);
}

async function PUTHandler(request: Request) {
	const m = getMessage();
	const [denied, organisationId] = await organisationOf(request);
	if (denied) return denied;
	const [bad, body] = await readBody(request);
	if (bad) return bad;
	const [missing, target] = await targetOf(organisationId, body);
	if (missing) return missing;
	const parsed = parseTargetSettings(body.overrides);
	if (!parsed.ok) {
		const message = parsed.error === "not_targetable" ? m.ENFORCEMENT_TARGET_NOT_TARGETABLE(parsed.key ?? "") : settingsErrorMessage(parsed.error, parsed.key);
		return Response.json({ err: message, key: parsed.key }, { status: 400 });
	}
	return write(request, organisationId, target, parsed.settings, "compliance.enforcement_policy.target.update", body);
}

async function DELETEHandler(request: Request) {
	const [denied, organisationId] = await organisationOf(request);
	if (denied) return denied;
	const [bad, body] = await readBody(request);
	if (bad) return bad;
	// Removing a group target whose group has left the directory still works.
	if (body.kind === "group" && typeof body.key === "string") {
		const id = body.key.trim();
		const [, existing] = await asaw(getTargetOverrides(organisationId, "group", id));
		if (existing && Object.keys(existing.overrides).length) {
			return write(request, organisationId, { kind: "group", key: id, label: existing.label }, {}, "compliance.enforcement_policy.target.delete", body);
		}
	}
	const [missing, target] = await targetOf(organisationId, body);
	if (missing) return missing;
	return write(request, organisationId, target, {}, "compliance.enforcement_policy.target.delete", body);
}

// SHIELD: project roles — targets are organisation-wide, so only the organisation role counts here.
export const GET = withRouteAccess("policies.read", GETHandler, { organisationWide: true });
export const PUT = withRouteAccess(
	"policies.manage",
	withRouteAccess("collector.policy", withAudit(PUTHandler), { organisationWide: true }),
	{ organisationWide: true }
);
export const DELETE = withRouteAccess(
	"policies.manage",
	withRouteAccess("collector.policy", withAudit(DELETEHandler), { organisationWide: true }),
	{ organisationWide: true }
);
