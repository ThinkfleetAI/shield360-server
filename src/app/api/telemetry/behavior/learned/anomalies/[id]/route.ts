import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { BEHAVIOR_HEADERS, BehaviorError, withBehaviorScope } from "@/lib/behavior/scope";
import { triageAnomaly } from "@/lib/behavior/traffic/store";
import { isAnomalyTriage } from "@/lib/behavior/traffic/shared";
import { parseJsonBody } from "@/utils/request-json";
// SHIELD: Next.js 15 — params arrive as a promise; the handler gets them resolved.
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// PATCH /api/telemetry/behavior/learned/anomalies/<id> — { status: expected | investigating | resolved | open }
//
// SHIELD: behavior learning — triage one anomaly of the caller's current
// environment (alerts.manage). "expected" teaches the model: the window is
// learned as normal and the subject's confidence falls (store.ts
// triageAnomaly). Audited with the statuses, never the evidence.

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
	if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some((k) => k !== "status") || !isAnomalyTriage(body.status)) {
		return Response.json({ err: m.BEHAVIOR_ERROR_INVALID_STATUS }, { status: 400, headers: BEHAVIOR_HEADERS });
	}
	const status = body.status;
	return withBehaviorScope(request, async (scope) => {
		const changed = await triageAnomaly(scope.databaseConfigId, id, status, scope.userId);
		if (!changed) throw new BehaviorError(m.BEHAVIOR_ERROR_NOT_FOUND, 404);
		await recordAuditEvent({
			action: "behavior.anomaly.update",
			category: "change",
			targetType: "behavior_anomaly",
			targetId: id,
			metadata: { tenantId: scope.databaseConfigId, subjectKind: changed.after.subjectKind, status: changed.after.status, previousStatus: changed.before.status },
		});
		return { anomaly: changed.after };
	});
}

export const PATCH = withResolvedParams(withRouteAccess("alerts.manage", PATCHHandler, { requireDbConfig: true }));
