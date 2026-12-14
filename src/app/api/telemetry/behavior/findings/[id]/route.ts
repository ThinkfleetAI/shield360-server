import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { BEHAVIOR_HEADERS, BehaviorError, withBehaviorScope } from "@/lib/behavior/scope";
import { changeFindingStatus } from "@/lib/behavior/store";
import { isBehaviorStatus } from "@/lib/behavior/shared";
import { parseJsonBody } from "@/utils/request-json";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// PATCH /api/telemetry/behavior/findings/<id> — { status: open | acknowledged | resolved }
//
// SHIELD: behavior engine — triage one finding of the caller's current
// environment (alerts.manage). A finding of another environment, or a
// security finding the caller may not see, is not found. Recorded in the
// audit log: the status before and after, never the evidence.

type Context = { params?: { id?: string } | Promise<{ id?: string }> };
const ID = /^[A-Za-z0-9_-]{1,64}$/;

async function PATCHHandler(request: Request, context: Context) {
	const m = getMessage();
	const id = (await context?.params)?.id;
	if (typeof id !== "string" || !ID.test(id)) return Response.json({ err: m.BEHAVIOR_ERROR_INVALID_ID }, { status: 400, headers: BEHAVIOR_HEADERS });
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const body = parsed.data as Record<string, unknown>;
	if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some((k) => k !== "status") || !isBehaviorStatus(body.status)) {
		return Response.json({ err: m.BEHAVIOR_ERROR_INVALID_STATUS }, { status: 400, headers: BEHAVIOR_HEADERS });
	}
	const status = body.status;
	return withBehaviorScope(request, async (scope) => {
		const changed = await changeFindingStatus(scope.databaseConfigId, id, status, scope.userId, { includeSecurity: scope.includeSecurity });
		if (!changed) throw new BehaviorError(m.BEHAVIOR_ERROR_NOT_FOUND, 404);
		await recordAuditEvent({
			action: "behavior.finding.update",
			category: "change",
			targetType: "behavior_finding",
			targetId: id,
			metadata: { tenantId: scope.databaseConfigId, kind: changed.after.kind, signal: changed.after.signal, status: changed.after.status, previousStatus: changed.before.status },
		});
		return { finding: changed.after };
	});
}

export const PATCH = withResolvedParams(withRouteAccess("alerts.manage", PATCHHandler, { requireDbConfig: true }));
