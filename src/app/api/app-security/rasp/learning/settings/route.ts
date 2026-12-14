import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { withLicensedChange } from "@/lib/licensing/enforcement";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { policyScope } from "@/lib/platform/sequence-policies/scope";
import { parseLearningThresholds } from "@/lib/security/rasp/learning";
import { getLearningSettings, saveLearningSettings } from "@/lib/security/rasp/learning-store";
import { raspQueueError } from "@/lib/security/rasp/queue-errors";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// PUT /api/app-security/rasp/learning/settings
//   { enabled?, windowDays?, minObservations?, minDistinctDays? }
//
// SHIELD: RASP learning mode — the caller's current environment's
// thresholds. Needs policies.manage, checked here. Malformed JSON and values
// out of bounds are 400 and write nothing. Audited with before and after.

const NO_STORE = { "Cache-Control": "private, no-store" };

async function PUTHandler(request: Request) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	let scope;
	try {
		scope = await policyScope(request);
	} catch (err) {
		return raspQueueError(err, m.RASP_LEARN_SETTINGS_FAILED);
	}
	if (!scope.canManage) return Response.json({ err: m.UNAUTHORIZED_USER }, { status: 403, headers: NO_STORE });
	try {
		const { thresholds: current } = await getLearningSettings(scope.databaseConfigId);
		const input = parseLearningThresholds(parsed.data, current);
		if (!input.ok) return Response.json({ err: m.RASP_LEARN_THRESHOLD_ERRORS[input.error] || m.MALFORMED_INPUTS }, { status: 400, headers: NO_STORE });
		const { before, after } = await saveLearningSettings(scope.databaseConfigId, input.thresholds, scope.userId || null);
		await recordAuditEvent({
			action: "rasp.learning.settings",
			category: "change",
			targetType: "environment",
			targetId: scope.databaseConfigId,
			metadata: { tenantId: scope.databaseConfigId, projectId: scope.projectId, before, after },
		});
		return Response.json({ data: { thresholds: after } }, { headers: NO_STORE });
	} catch (err) {
		return raspQueueError(err, m.RASP_LEARN_SETTINGS_FAILED);
	}
}

export const PUT = withLicensedChange(withRouteAccess("policies.manage", PUTHandler, { requireDbConfig: true }));
