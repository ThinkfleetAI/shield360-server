import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { withLicensedChange } from "@/lib/licensing/enforcement";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { policyScope, routeParam } from "@/lib/platform/sequence-policies/scope";
import { dismissSuggestion } from "@/lib/security/rasp/learning-store";
import { raspQueueError } from "@/lib/security/rasp/queue-errors";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// POST /api/app-security/rasp/learning/suggestions/:id/dismiss
//
// SHIELD: RASP learning mode — dismisses a suggestion. It is kept with the
// evidence it had, and not suggested again unless the evidence changes
// materially. Nothing in the settings changes. Needs policies.manage,
// checked here; another project's suggestion is 404. Audited.

const NO_STORE = { "Cache-Control": "private, no-store" };
const SUGGESTION_ID = /^[a-z0-9]{20,40}$/i;

async function POSTHandler(request: Request, context: { params?: Record<string, string> | Promise<Record<string, string>> }) {
	const m = getMessage();
	const id = await routeParam(context);
	if (!id || !SUGGESTION_ID.test(id)) return Response.json({ err: m.RASP_LEARN_ID_INVALID }, { status: 400, headers: NO_STORE });
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	let scope;
	try {
		scope = await policyScope(request);
	} catch (err) {
		return raspQueueError(err, m.RASP_LEARN_DISMISS_FAILED);
	}
	if (!scope.canManage) return Response.json({ err: m.UNAUTHORIZED_USER }, { status: 403, headers: NO_STORE });
	try {
		const suggestion = await dismissSuggestion(scope.databaseConfigId, id, scope.userId || null);
		if (!suggestion) return Response.json({ err: m.RASP_LEARN_NOT_FOUND }, { status: 404, headers: NO_STORE });
		await recordAuditEvent({
			action: "rasp.learning.dismiss",
			category: "change",
			targetType: "app",
			targetId: suggestion.app,
			metadata: {
				tenantId: scope.databaseConfigId,
				projectId: scope.projectId,
				suggestionId: suggestion.id,
				kind: suggestion.kind,
				attack: suggestion.attack,
				rule: suggestion.rule,
				route: suggestion.route,
				evidence: { observations: suggestion.evidence.observations, distinctDays: suggestion.evidence.distinctDays, windowDays: suggestion.evidence.windowDays },
			},
		});
		return Response.json({ data: { suggestion } }, { headers: NO_STORE });
	} catch (err) {
		return raspQueueError(err, m.RASP_LEARN_DISMISS_FAILED);
	}
}

export const POST = withResolvedParams(withLicensedChange(withRouteAccess("policies.manage", POSTHandler, { requireDbConfig: true })));
