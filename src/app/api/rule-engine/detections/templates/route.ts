import { withRouteAccess } from "@/lib/access/route-access";
import { readDetectionJson, withDetectionScope } from "@/lib/platform/detections/scope";
import { listTemplates } from "@/lib/platform/detections/store";
// SHIELD: change control — freeze, change comment and approval.
import { enableTemplateChange } from "@/lib/platform/detections/changes";

export const dynamic = "force-dynamic";

// SHIELD: the detection template library.
//
// GET  — every template, and for each the rule made from it in this config, if any.
// POST — { key }: one click to enable. The first time, a rule is made from the
//        template, switched on; afterwards that rule is switched on as it stands.

async function GETHandler(request: Request) {
	return withDetectionScope(request, async (scope) => ({ templates: await listTemplates(scope.databaseConfigId), canManage: scope.canManage }));
}

async function POSTHandler(request: Request) {
	const [bad, body] = await readDetectionJson(request);
	if (bad) return bad;
	return withDetectionScope(request, (scope) => enableTemplateChange(scope, body));
}

export const GET = withRouteAccess("collector.read", GETHandler);
export const POST = withRouteAccess("rule_engine.configure", POSTHandler);
