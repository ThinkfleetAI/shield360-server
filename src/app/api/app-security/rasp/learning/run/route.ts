import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { withLicensedChange } from "@/lib/licensing/enforcement";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { policyScope } from "@/lib/platform/sequence-policies/scope";
import { runLearning } from "@/lib/security/rasp/learning-store";
import { raspQueueError } from "@/lib/security/rasp/queue-errors";

export const dynamic = "force-dynamic";

// POST /api/app-security/rasp/learning/run
//
// SHIELD: RASP learning mode — learns now for the caller's current
// environment instead of waiting for the scheduled run. It only writes
// suggestions (nothing is applied), but it is a change, so it needs
// policies.manage like every queue decision, checked here. Audited.

const NO_STORE = { "Cache-Control": "private, no-store" };

async function POSTHandler(request: Request) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	let scope;
	try {
		scope = await policyScope(request);
	} catch (err) {
		return raspQueueError(err, m.RASP_LEARN_RUN_FAILED);
	}
	if (!scope.canManage) return Response.json({ err: m.UNAUTHORIZED_USER }, { status: 403, headers: NO_STORE });
	try {
		const result = await runLearning(scope.databaseConfigId);
		await recordAuditEvent({
			action: "rasp.learning.run",
			category: "change",
			targetType: "environment",
			targetId: scope.databaseConfigId,
			metadata: { tenantId: scope.databaseConfigId, projectId: scope.projectId, ...result },
		});
		return Response.json({ data: result }, { headers: NO_STORE });
	} catch (err) {
		return raspQueueError(err, m.RASP_LEARN_RUN_FAILED);
	}
}

export const POST = withLicensedChange(withRouteAccess("policies.manage", POSTHandler, { requireDbConfig: true }));
