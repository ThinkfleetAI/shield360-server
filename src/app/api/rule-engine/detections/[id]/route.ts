import { withRouteAccess } from "@/lib/access/route-access";
import { readDetectionJson, readOptionalDetectionJson, routeParam, withDetectionScope } from "@/lib/platform/detections/scope";
import { getDetectionRule } from "@/lib/platform/detections/store";
// SHIELD: change control — freeze, change comment and approval.
import { deleteRuleChange, updateRuleChange } from "@/lib/platform/detections/changes";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: one detection rule of the caller's current config.
//
// GET    — the rule, its run state and its version history.
// PATCH  — any of its fields; what is left out keeps its value. Switching it
//          on or off is a PATCH of `enabled`.
// DELETE — removes it, its history and its cooldowns.
//
// SHIELD: change control — a change may carry `changeComment`. A freeze
// answers 423; with approval required the change answers 202 with the
// pending change, and nothing is saved until someone else approves it.

type Context = { params?: Record<string, string> | Promise<Record<string, string>> };

async function GETHandler(request: Request, context: Context) {
	const id = (await routeParam(context)) || "";
	return withDetectionScope(request, (scope) => getDetectionRule(scope.databaseConfigId, id));
}

async function PATCHHandler(request: Request, context: Context) {
	const [bad, body] = await readDetectionJson(request);
	if (bad) return bad;
	const id = (await routeParam(context)) || "";
	return withDetectionScope(request, (scope) => updateRuleChange(scope, id, body));
}

async function DELETEHandler(request: Request, context: Context) {
	const [bad, body] = await readOptionalDetectionJson(request);
	if (bad) return bad;
	const id = (await routeParam(context)) || "";
	return withDetectionScope(request, (scope) => deleteRuleChange(scope, id, body));
}

export const GET = withResolvedParams(withRouteAccess("collector.read", GETHandler));
export const PATCH = withResolvedParams(withRouteAccess("rule_engine.configure", PATCHHandler));
export const DELETE = withResolvedParams(withRouteAccess("rule_engine.configure", DELETEHandler));
