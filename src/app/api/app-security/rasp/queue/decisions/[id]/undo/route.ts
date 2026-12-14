import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { withLicensedChange } from "@/lib/licensing/enforcement";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { policyScope, routeParam } from "@/lib/platform/sequence-policies/scope";
import { isSerializationFailure, raspQueueError } from "@/lib/security/rasp/queue-errors";
import { settingsDigest, undoQueueDecision } from "@/lib/security/rasp/queue-store";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// POST /api/app-security/rasp/queue/decisions/:id/undo
//
// SHIELD: RASP decision queue — undoes a decision: puts back exactly what it
// changed in the app's settings (only where nothing changed it since; else
// 409) and marks it undone. Needs policies.manage, checked here; the decision
// must belong to the caller's current environment (another project's id is
// 404). Audited.

const NO_STORE = { "Cache-Control": "private, no-store" };
const DECISION_ID = /^[a-z0-9]{20,40}$/i;

async function POSTHandler(request: Request, context: { params?: Record<string, string> | Promise<Record<string, string>> }) {
	const m = getMessage();
	const id = await routeParam(context);
	if (!id || !DECISION_ID.test(id)) return Response.json({ err: m.RASP_QUEUE_ID_INVALID }, { status: 400, headers: NO_STORE });
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;

	let scope;
	try {
		scope = await policyScope(request);
	} catch (err) {
		return raspQueueError(err, m.RASP_QUEUE_UNDO_FAILED);
	}
	if (!scope.canManage) return Response.json({ err: m.UNAUTHORIZED_USER }, { status: 403, headers: NO_STORE });

	try {
		// SHIELD: undoing an Edge decoy block changes Edge's settings: collector.manage, as the Edge settings need.
		const result = await undoQueueDecision(scope.databaseConfigId, id, scope.userId || null, new Date(), { canEditEdge: scope.canManageEdge });
		if (!result.ok) {
			if (result.reason === "edge_forbidden") return Response.json({ err: m.RASP_QUEUE_EDGE_FORBIDDEN }, { status: 403, headers: NO_STORE });
			if (result.reason === "not_found") return Response.json({ err: m.RASP_QUEUE_NOT_FOUND }, { status: 404, headers: NO_STORE });
			return Response.json({ err: m.RASP_QUEUE_UNDO_CONFLICT }, { status: 409, headers: NO_STORE });
		}
		const d = result.decision;
		await recordAuditEvent({
			action: "rasp.queue.undo",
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
				...(result.before ? { before: settingsDigest(result.before) } : {}),
				...(result.after ? { after: settingsDigest(result.after) } : {}),
			},
		});
		return Response.json({ data: { decision: d } }, { headers: NO_STORE });
	} catch (err) {
		if (isSerializationFailure(err)) return Response.json({ err: m.RASP_QUEUE_BUSY }, { status: 409, headers: NO_STORE });
		return raspQueueError(err, m.RASP_QUEUE_UNDO_FAILED);
	}
}

export const POST = withResolvedParams(withLicensedChange(withRouteAccess("policies.manage", POSTHandler, { requireDbConfig: true })));
