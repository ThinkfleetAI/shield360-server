import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { withLicensedChange } from "@/lib/licensing/enforcement";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { policyScope, routeParam } from "@/lib/platform/sequence-policies/scope";
import { acceptSuggestion } from "@/lib/security/rasp/learning-store";
import { MAX_NOTE_LENGTH } from "@/lib/security/rasp/queue";
import { isSerializationFailure, raspQueueError } from "@/lib/security/rasp/queue-errors";
import { settingsDigest } from "@/lib/security/rasp/queue-store";
import { parseJsonBody } from "@/utils/request-json";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// POST /api/app-security/rasp/learning/suggestions/:id/accept { value?, note? }
//
// SHIELD: RASP learning mode — accepts a suggestion through the decision
// queue's own path: an allow entry becomes a false-positive decision with
// that entry, a mode a block decision, a rule a custom-rule decision. So the
// change lands in the app's settings or rules (the signed config's source)
// in a transaction, is audited as a queue decision, and Undo in the Decided
// view takes it back. Needs policies.manage, checked here; the suggestion
// must belong to the caller's current environment (another project's id is
// 404). Malformed JSON and bad fields are 400 and write nothing.

const NO_STORE = { "Cache-Control": "private, no-store" };
const SUGGESTION_ID = /^[a-z0-9]{20,40}$/i;

async function POSTHandler(request: Request, context: { params?: Record<string, string> | Promise<Record<string, string>> }) {
	const m = getMessage();
	const id = await routeParam(context);
	if (!id || !SUGGESTION_ID.test(id)) return Response.json({ err: m.RASP_LEARN_ID_INVALID }, { status: 400, headers: NO_STORE });
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const body = parsed.data && typeof parsed.data === "object" && !Array.isArray(parsed.data) ? (parsed.data as Record<string, unknown>) : null;
	if (!body) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400, headers: NO_STORE });
	if (body.value !== undefined && body.value !== null && typeof body.value !== "string") return Response.json({ err: m.RASP_QUEUE_INPUT_ERRORS.value }, { status: 400, headers: NO_STORE });
	if (body.note !== undefined && body.note !== null && typeof body.note !== "string") return Response.json({ err: m.RASP_QUEUE_INPUT_ERRORS.note }, { status: 400, headers: NO_STORE });
	const note = typeof body.note === "string" ? body.note.trim() : "";
	if (note.length > MAX_NOTE_LENGTH) return Response.json({ err: m.RASP_QUEUE_INPUT_ERRORS.note }, { status: 400, headers: NO_STORE });
	const value = typeof body.value === "string" ? body.value.trim() : "";

	let scope;
	try {
		scope = await policyScope(request);
	} catch (err) {
		return raspQueueError(err, m.RASP_QUEUE_DECIDE_FAILED);
	}
	if (!scope.canManage) return Response.json({ err: m.UNAUTHORIZED_USER }, { status: 403, headers: NO_STORE });

	try {
		const result = await acceptSuggestion(scope.databaseConfigId, id, { ...(value ? { value } : {}), note }, scope.userId || null, m.RASP_QUEUE_PATCH_TITLE(m.RASP_QUEUE_NO_ROUTE));
		if (!result.ok) {
			if (result.reason === "not_found") return Response.json({ err: m.RASP_LEARN_NOT_FOUND }, { status: 404, headers: NO_STORE });
			if (result.reason === "conflict") return Response.json({ err: m.RASP_QUEUE_CONFLICT }, { status: 409, headers: NO_STORE });
			const text = m.RASP_LEARN_REFUSALS[result.reason] || m.RASP_QUEUE_REFUSALS[result.reason] || m.RASP_QUEUE_DECIDE_FAILED;
			return Response.json({ err: text }, { status: 400, headers: NO_STORE });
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
				source: "learning",
				suggestionId: result.suggestion.id,
				suggestionKind: result.suggestion.kind,
				evidence: { observations: result.suggestion.evidence.observations, distinctDays: result.suggestion.evidence.distinctDays, windowDays: result.suggestion.evidence.windowDays },
				attack: d.attack,
				rule: d.rule,
				route: d.route,
				action: d.action,
				change: result.change,
				...(d.note ? { note: d.note } : {}),
				...(result.before ? { before: settingsDigest(result.before) } : {}),
				...(result.after ? { after: settingsDigest(result.after) } : {}),
				...(result.rule ? { customRule: { id: result.rule.id, name: result.rule.name, expression: result.rule.expression, action: result.rule.action, apps: result.rule.apps } } : {}),
			},
		});
		return Response.json({ data: { decision: d, suggestion: result.suggestion } }, { status: 201, headers: NO_STORE });
	} catch (err) {
		if (isSerializationFailure(err)) return Response.json({ err: m.RASP_QUEUE_BUSY }, { status: 409, headers: NO_STORE });
		return raspQueueError(err, m.RASP_QUEUE_DECIDE_FAILED);
	}
}

export const POST = withResolvedParams(withLicensedChange(withRouteAccess("policies.manage", POSTHandler, { requireDbConfig: true })));
