import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { withLicensedChange } from "@/lib/licensing/enforcement";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { policyScope } from "@/lib/platform/sequence-policies/scope";
import { appNameOf } from "@/lib/security/app-identity";
import { parseBehaviorDecision } from "@/lib/security/rasp/behavior";
import { decideBehavior } from "@/lib/security/rasp/behavior-store";
import { isSerializationFailure, raspQueueError } from "@/lib/security/rasp/queue-errors";
import { parseJsonBody } from "@/utils/request-json";
// SHIELD: free app protection — the plan's protected apps on the free tool.
import { refuseUnprotectedApp } from "@/lib/billing/app-protection";

export const dynamic = "force-dynamic";

// POST /api/app-security/rasp/behavior-profile/decisions
//   { app, op: start | settings | reset | approve | deny | remove | manual, note?,
//     settings?: { mode, learningDays, relearnDays, blockCategories },
//     route?, category?, shape?, list?: profile | deny, entryId? }
//
// SHIELD: behavior profiles — every change to an app's behavior profile.
// Needs policies.manage (the permission that changes runtime protection),
// checked here on the server; the environment is the caller's current one.
// Each change is a decision of the RASP decision queue written in the same
// transaction, so it is audited here, signed into the app's config with its
// next poll and undone with POST /api/app-security/rasp/queue/decisions/:id/undo.
// Malformed JSON and bad fields are 400 and write nothing.

const NO_STORE = { "Cache-Control": "private, no-store" };

async function POSTHandler(request: Request) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const input = parseBehaviorDecision(parsed.data, (v) => appNameOf(v) || null);
	if (!input.ok) return Response.json({ err: m.RASP_BEHAVIOR_INPUT_ERRORS[input.error] || m.MALFORMED_INPUTS }, { status: 400, headers: NO_STORE });

	let scope;
	try {
		scope = await policyScope(request);
	} catch (err) {
		return raspQueueError(err, m.RASP_BEHAVIOR_DECIDE_FAILED);
	}
	if (!scope.canManage) return Response.json({ err: m.UNAUTHORIZED_USER }, { status: 403, headers: NO_STORE });
	const limited = await refuseUnprotectedApp(request, scope.organisationId, input.input.app);
	if (limited) return limited;

	try {
		const result = await decideBehavior(scope.databaseConfigId, input.input, scope.userId || null);
		if (!result.ok) {
			const status = result.reason === "not_found" ? 404 : result.reason === "profile_full" ? 400 : 409;
			return Response.json({ err: m.RASP_BEHAVIOR_REFUSALS[result.reason] || m.RASP_BEHAVIOR_DECIDE_FAILED }, { status, headers: NO_STORE });
		}
		const d = result.decision;
		await recordAuditEvent({
			action: "rasp.behavior.decide",
			category: "change",
			targetType: "app",
			targetId: d.app,
			metadata: { tenantId: scope.databaseConfigId, projectId: scope.projectId, decisionId: d.id, op: result.change.op, change: result.change, ...(d.note ? { note: d.note } : {}) },
		});
		return Response.json({ data: { decision: d } }, { status: 201, headers: NO_STORE });
	} catch (err) {
		if (isSerializationFailure(err)) return Response.json({ err: m.RASP_QUEUE_BUSY }, { status: 409, headers: NO_STORE });
		return raspQueueError(err, m.RASP_BEHAVIOR_DECIDE_FAILED);
	}
}

export const POST = withLicensedChange(withRouteAccess("policies.manage", POSTHandler, { requireDbConfig: true }));
