import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { readDetectionJson, routeParam, withDetectionScope } from "@/lib/platform/detections/scope";
import { revertRuleChange } from "@/lib/platform/detections/changes";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: change control — restore a detection rule of the caller's current
// config to an earlier version.
//
// POST { version, changeComment? } — that version's rule, validated as a
//      save would be, saved as a new version ("reverted"). A freeze answers
//      423; with approval required it answers 202 with the pending change.

type Context = { params?: Record<string, string> | Promise<Record<string, string>> };

async function POSTHandler(request: Request, context: Context) {
	const [bad, body] = await readDetectionJson(request);
	if (bad) return bad;
	const id = (await routeParam(context)) || "";
	return withDetectionScope(request, (scope) => revertRuleChange(scope, id, body));
}

export const POST = withResolvedParams(withRouteAccess("rule_engine.configure", withAudit(POSTHandler)));
