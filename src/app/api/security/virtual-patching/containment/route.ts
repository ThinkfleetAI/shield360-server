import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withLicensedChange } from "@/lib/licensing/enforcement";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { PolicyError, policyScope } from "@/lib/platform/sequence-policies/scope";
import { checkChange } from "@/lib/platform/change-control/settings";
import { CHANGE_COMMENT_FIELD } from "@/lib/platform/change-control/types";
import { containmentTargetOf, isHostTarget, parseAllowEdit } from "@/lib/security/os-layer/containment";
import { parseContainmentProtect } from "@/lib/security/os-layer/containment-protect";
import { applyContainmentProtect, setContainmentAllow } from "@/lib/security/os-layer/containment-protect-store";
import { EVENTS_WINDOW_DAYS, readContainmentEvents, readPolicy } from "@/lib/security/os-layer/containment-store";
import { consoleLog } from "@/utils/log";
import { parseJsonBody } from "@/utils/request-json";
// SHIELD: free app protection — the plan's protected apps on the free tool.
import { refuseUnprotectedApp } from "@/lib/billing/app-protection";

export const dynamic = "force-dynamic";

// SHIELD: virtual patching, OS layer — runtime containment of a host or
// workload by the controller (lib/security/os-layer/), from Known CVEs.
//
// GET   ?target=<host:node | workload> — the target's policy (mode, learning
//       period, allow lists, what was learned, the mechanisms its controller
//       reported) and its containment events of the last 7 days.
// POST  { advisory, asset, mode: "monitor" | "block" | "off", confirmBlock?, changeComment? }
//       Protect for an OS package exposure: monitor first (a learning period
//       starts), block as a second step with confirmBlock (409 monitor_first
//       / confirm_block), off only what this route switched on (409
//       not_flow_enabled). 404 when the advisory does not affect an OS
//       package of that asset here.
// PATCH { target, exec?, write?, hosts?, protectedPaths?, learningHours?, changeComment? }
//       Replaces the target's allow lists; one bad entry refuses the edit (400).
//
// The environment is always the caller's current one (policyScope). Reading
// needs the Known CVEs read permission; changing needs policies.manage, the
// manage check on the project, change control's freeze and comment check, and
// the licensed-change and read-only gates. Malformed JSON is 400. The
// controllers get the change on their next poll; the poll validates it again
// (validateContainmentConfig) and so does the controller.

const NO_STORE = { "Cache-Control": "private, no-store" };

async function scopeOf(request: Request) {
	try {
		return { scope: await policyScope(request) };
	} catch (err) {
		if (err instanceof PolicyError) return { response: Response.json({ err: err.message }, { status: err.status, headers: NO_STORE }) };
		throw err;
	}
}

async function GETHandler(request: Request) {
	const m = getMessage();
	const raw = new URL(request.url).searchParams.get("target");
	const target = containmentTargetOf(raw);
	if (!target || target !== raw) return Response.json({ err: m.KCVE_CONTAINMENT_INPUT_ERRORS.target, field: "target" }, { status: 400, headers: NO_STORE });
	const { scope, response } = await scopeOf(request);
	if (!scope) return response;
	try {
		const [policy, events] = await Promise.all([readPolicy(scope.databaseConfigId, target), readContainmentEvents(scope.databaseConfigId, target)]);
		return Response.json(
			{
				data: {
					target,
					policy: policy
						? { mode: policy.mode, learnUntil: policy.learnUntil?.toISOString() ?? null, learningHours: policy.learningHours, allow: policy.allow, learned: policy.learned, reported: policy.reported, reportedAt: policy.reportedAt?.toISOString() ?? null }
						: null,
					events,
					eventsDays: EVENTS_WINDOW_DAYS,
					canManage: scope.canManage,
				},
			},
			{ headers: NO_STORE }
		);
	} catch (err) {
		consoleLog(`Known CVEs containment read failed: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: m.KCVE_CONTAINMENT_READ_FAILED }, { status: 500, headers: NO_STORE });
	}
}

async function POSTHandler(request: Request) {
	const m = getMessage();
	const closed = await refuseWhenReadOnly(request);
	if (closed) return closed;
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const input = parseContainmentProtect(parsed.data);
	if (!input.ok) return Response.json({ err: m.KCVE_CONTAINMENT_INPUT_ERRORS[input.error] || m.MALFORMED_INPUTS, field: input.error }, { status: 400, headers: NO_STORE });
	const { scope, response } = await scopeOf(request);
	if (!scope) return response;
	if (!scope.canManage) return Response.json({ err: m.UNAUTHORIZED_USER }, { status: 403, headers: NO_STORE });
	const [stopped] = await checkChange(scope.organisationId, scope.userId, input.input.comment);
	if (stopped) return stopped;
	if (input.input.mode !== "off" && !isHostTarget(input.input.asset)) {
		const limited = await refuseUnprotectedApp(request, scope.organisationId, input.input.asset);
		if (limited) return limited;
	}
	try {
		const outcome = await applyContainmentProtect({ databaseConfigId: scope.databaseConfigId, projectId: scope.projectId, userId: scope.userId || null }, input.input);
		switch (outcome.kind) {
			case "not_affected":
				return Response.json({ err: m.KCVE_CONTAINMENT_NOT_AFFECTED }, { status: 404, headers: NO_STORE });
			case "refused":
				return Response.json({ err: m.KCVE_CONTAINMENT_REFUSALS[outcome.reason], code: outcome.reason }, { status: 409, headers: NO_STORE });
			case "done":
				return Response.json({ data: { advisory: input.input.advisory, asset: input.input.asset, changed: outcome.changed, mode: outcome.mode, viaFlow: outcome.viaFlow, learnUntil: outcome.learnUntil } }, { headers: NO_STORE });
		}
	} catch (err) {
		consoleLog(`Known CVEs containment protect failed: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: m.KCVE_CONTAINMENT_FAILED }, { status: 500, headers: NO_STORE });
	}
}

async function PATCHHandler(request: Request) {
	const m = getMessage();
	const closed = await refuseWhenReadOnly(request);
	if (closed) return closed;
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const body = parsed.data && typeof parsed.data === "object" && !Array.isArray(parsed.data) ? { ...(parsed.data as Record<string, unknown>) } : parsed.data;
	let comment: unknown;
	if (body && typeof body === "object" && !Array.isArray(body) && CHANGE_COMMENT_FIELD in body) {
		comment = (body as Record<string, unknown>)[CHANGE_COMMENT_FIELD];
		delete (body as Record<string, unknown>)[CHANGE_COMMENT_FIELD];
	}
	const edit = parseAllowEdit(body);
	if (!edit.ok) return Response.json({ err: m.KCVE_CONTAINMENT_INPUT_ERRORS[edit.error] || m.MALFORMED_INPUTS, field: edit.error }, { status: 400, headers: NO_STORE });
	const { scope, response } = await scopeOf(request);
	if (!scope) return response;
	if (!scope.canManage) return Response.json({ err: m.UNAUTHORIZED_USER }, { status: 403, headers: NO_STORE });
	const [stopped] = await checkChange(scope.organisationId, scope.userId, comment);
	if (stopped) return stopped;
	try {
		await setContainmentAllow({ databaseConfigId: scope.databaseConfigId, projectId: scope.projectId, userId: scope.userId || null }, edit.edit);
		return Response.json({ data: { target: edit.edit.target, allow: edit.edit.allow } }, { headers: NO_STORE });
	} catch (err) {
		consoleLog(`Known CVEs containment allow list failed: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: m.KCVE_CONTAINMENT_FAILED }, { status: 500, headers: NO_STORE });
	}
}

export const GET = withRouteAccess("compliance.dataprotection.view", GETHandler, { requireDbConfig: true });
export const POST = withLicensedChange(withRouteAccess("policies.manage", POSTHandler, { requireDbConfig: true }));
export const PATCH = withLicensedChange(withRouteAccess("policies.manage", PATCHHandler, { requireDbConfig: true }));
