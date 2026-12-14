import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { BEHAVIOR_HEADERS, BehaviorError, withBehaviorScope } from "@/lib/behavior/scope";
import { labelPattern } from "@/lib/behavior/traffic/store";
import { isPatternLabel } from "@/lib/behavior/traffic/shared";
import { parseJsonBody } from "@/utils/request-json";
// SHIELD: Next.js 15 — params arrive as a promise; the handler gets them resolved.
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// PATCH /api/telemetry/behavior/learned/patterns/<id> — { label: expected | unexpected | unlabeled }
//
// SHIELD: behavior learning — label one discovered behavior of the caller's
// current environment (alerts.manage). The previous label is closed in the
// behavior's history, not overwritten (bi-temporal).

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
	if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some((k) => k !== "label") || !isPatternLabel(body.label)) {
		return Response.json({ err: m.LB_ERROR_INVALID_LABEL }, { status: 400, headers: BEHAVIOR_HEADERS });
	}
	const label = body.label;
	return withBehaviorScope(request, async (scope) => {
		const changed = await labelPattern(scope.databaseConfigId, id, label, scope.userId);
		if (!changed) throw new BehaviorError(m.BEHAVIOR_ERROR_NOT_FOUND, 404);
		await recordAuditEvent({
			action: "behavior.pattern.label",
			category: "change",
			targetType: "behavior_pattern",
			targetId: id,
			metadata: { tenantId: scope.databaseConfigId, kind: changed.after.kind, label, previousLabel: changed.before },
		});
		return { pattern: changed.after };
	});
}

export const PATCH = withResolvedParams(withRouteAccess("alerts.manage", PATCHHandler, { requireDbConfig: true }));
