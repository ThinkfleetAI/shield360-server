import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { withLicensedChange } from "@/lib/licensing/enforcement";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { policyScope } from "@/lib/platform/sequence-policies/scope";
import { parseQueueDecision } from "@/lib/security/rasp/queue";
import { isSerializationFailure, raspQueueError } from "@/lib/security/rasp/queue-errors";
import { decideQueueItem, settingsDigest } from "@/lib/security/rasp/queue-store";
import { parseJsonBody } from "@/utils/request-json";
// SHIELD: free app protection — the plan's protected apps on the free tool.
import { refuseUnprotectedApp } from "@/lib/billing/app-protection";

export const dynamic = "force-dynamic";

// POST /api/app-security/rasp/queue/decisions
//   { app, attack, rule, route, action: block | patch | false_positive | snooze,
//     value?, days?, methods?, markers?, enforce?, note?, source?: app | edge }
//
// SHIELD: RASP decision queue — a reviewer's decision on one group. Needs
// policies.manage (the permission that changes runtime protection settings),
// checked here on the server; the environment is the caller's current one,
// checked to belong to their organisation. The decision changes the app's
// settings (the source of the signed config the SDKs fetch) in the same
// transaction and is audited with what it changed. Malformed JSON and bad
// fields are 400 and write nothing; a group with a decision in force is 409.

const NO_STORE = { "Cache-Control": "private, no-store" };

async function POSTHandler(request: Request) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const input = parseQueueDecision(parsed.data);
	if (!input.ok) return Response.json({ err: m.RASP_QUEUE_INPUT_ERRORS[input.error] || m.MALFORMED_INPUTS }, { status: 400, headers: NO_STORE });

	let scope;
	try {
		scope = await policyScope(request);
	} catch (err) {
		return raspQueueError(err, m.RASP_QUEUE_DECIDE_FAILED);
	}
	if (!scope.canManage) return Response.json({ err: m.UNAUTHORIZED_USER }, { status: 403, headers: NO_STORE });
	// SHIELD: free app protection — a decision changes the app's protection: only for the apps the plan includes.
	const limited = await refuseUnprotectedApp(request, scope.organisationId, input.input.app);
	if (limited) return limited;
	// SHIELD: decisions in one place — blocking an Edge group changes Edge's settings: collector.manage, as the Edge settings need.
	if (input.input.action === "block" && input.input.source === "edge" && !scope.canManageEdge) {
		return Response.json({ err: m.RASP_QUEUE_EDGE_FORBIDDEN }, { status: 403, headers: NO_STORE });
	}

	try {
		const route = input.input.route || m.RASP_QUEUE_NO_ROUTE;
		const result = await decideQueueItem(scope.databaseConfigId, input.input, scope.userId || null, m.RASP_QUEUE_PATCH_TITLE(route));
		if (!result.ok) {
			if (result.reason === "conflict") return Response.json({ err: m.RASP_QUEUE_CONFLICT }, { status: 409, headers: NO_STORE });
			return Response.json({ err: m.RASP_QUEUE_REFUSALS[result.reason] || m.RASP_QUEUE_DECIDE_FAILED }, { status: 400, headers: NO_STORE });
		}
		const d = result.decision;
		await recordAuditEvent({
			action: "rasp.queue.decide",
			category: "change",
			targetType: "app",
			targetId: d.app,
			metadata: {
				tenantId: scope.databaseConfigId,
				projectId: scope.projectId,
				decisionId: d.id,
				attack: d.attack,
				rule: d.rule,
				route: d.route,
				action: d.action,
				change: result.change,
				...(d.snoozeUntil ? { snoozeUntil: d.snoozeUntil } : {}),
				...(d.note ? { note: d.note } : {}),
				before: settingsDigest(result.before),
				after: settingsDigest(result.after),
			},
		});
		return Response.json({ data: { decision: d } }, { status: 201, headers: NO_STORE });
	} catch (err) {
		if (isSerializationFailure(err)) return Response.json({ err: m.RASP_QUEUE_BUSY }, { status: 409, headers: NO_STORE });
		return raspQueueError(err, m.RASP_QUEUE_DECIDE_FAILED);
	}
}

export const POST = withLicensedChange(withRouteAccess("policies.manage", POSTHandler, { requireDbConfig: true }));
