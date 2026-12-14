import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAccessLog } from "@/lib/audit/route";
import { policyScope } from "@/lib/platform/sequence-policies/scope";
import type { LearningResponse } from "@/lib/security/rasp/learning";
import { getLearningSettings, listSuggestions } from "@/lib/security/rasp/learning-store";
import { raspQueueError } from "@/lib/security/rasp/queue-errors";

export const dynamic = "force-dynamic";

// GET /api/app-security/rasp/learning
//
// SHIELD: RASP learning mode — the open suggestions learned from what the
// caller's current environment reported, with its thresholds and when
// learning last ran. The same permission as reading the decision queue (Data
// protection); the environment is the caller's current one, checked to
// belong to their organisation. Never an input value.

const NO_STORE = { "Cache-Control": "private, no-store" };

async function GETHandler(request: Request) {
	const m = getMessage();
	try {
		const scope = await policyScope(request);
		const [suggestions, settings] = await Promise.all([listSuggestions(scope.databaseConfigId), getLearningSettings(scope.databaseConfigId)]);
		const data: LearningResponse = { suggestions, thresholds: settings.thresholds, lastRunAt: settings.lastRunAt, canManage: scope.canManage };
		return Response.json({ data }, { headers: NO_STORE });
	} catch (err) {
		return raspQueueError(err, m.RASP_LEARN_LOAD_FAILED);
	}
}

export const GET = withAccessLog("security.rasp.learning.read", withRouteAccess("compliance.dataprotection.view", GETHandler, { requireDbConfig: true }));
