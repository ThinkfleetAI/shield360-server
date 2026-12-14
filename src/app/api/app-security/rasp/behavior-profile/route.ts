import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAccessLog } from "@/lib/audit/route";
import { policyScope } from "@/lib/platform/sequence-policies/scope";
import { appNameOf } from "@/lib/security/app-identity";
import { getBehaviorProfile } from "@/lib/security/rasp/behavior-store";
import { raspQueueError } from "@/lib/security/rasp/queue-errors";

export const dynamic = "force-dynamic";

// GET /api/app-security/rasp/behavior-profile?app=<application name>
//
// SHIELD: behavior profiles — one app's behavior profile: its settings and
// learning state, learned and admin-decided entries, items to review, shapes
// new since the profile, and the behavior decisions in force. The same
// permission as reading the decision queue (Data protection); the environment
// is the caller's current one, checked to belong to their organisation.
// Only masked shapes and counts.

const NO_STORE = { "Cache-Control": "private, no-store" };

async function GETHandler(request: Request) {
	const m = getMessage();
	const app = appNameOf(new URL(request.url).searchParams.get("app"));
	if (!app) return Response.json({ err: m.RASP_BEHAVIOR_APP_REQUIRED }, { status: 400, headers: NO_STORE });
	try {
		const scope = await policyScope(request);
		const data = await getBehaviorProfile(scope.databaseConfigId, app, scope.canManage);
		return Response.json({ data }, { headers: NO_STORE });
	} catch (err) {
		return raspQueueError(err, m.RASP_BEHAVIOR_LOAD_FAILED);
	}
}

export const GET = withAccessLog("security.rasp.behavior.read", withRouteAccess("compliance.dataprotection.view", GETHandler, { requireDbConfig: true }));
