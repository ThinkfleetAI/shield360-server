import { withRouteAccess } from "@/lib/access/route-access";
import { allows } from "@/lib/rbac/permissions";
import { readDetectionJson, withDetectionScope } from "@/lib/platform/detections/scope";
import { signalSummaries } from "@/lib/platform/detections/signals";
import { listDetectionRules } from "@/lib/platform/detections/store";
// SHIELD: change control — freeze, change comment and approval.
import { createRuleChange } from "@/lib/platform/detections/changes";

export const dynamic = "force-dynamic";

// SHIELD: detection rules of the caller's current project and environment.
//
// GET  /api/rule-engine/detections — every rule with its run state, the signal
//      catalogue (names and types, never SQL) with which signals the caller
//      may build on, and whether they may change rules.
// POST /api/rule-engine/detections — add a rule. Validated on the server; the
//      config is never taken from the body.

async function GETHandler(request: Request) {
	return withDetectionScope(request, async (scope) => ({
		rules: await listDetectionRules(scope.databaseConfigId),
		signals: signalSummaries().map((signal) => ({ ...signal, allowed: allows(scope.permissions, signal.permission) })),
		canManage: scope.canManage,
		// SHIELD: agent containment — presentation only; saves check it (store.ts assertContainAccess).
		canContain: scope.canContain,
	}));
}

async function POSTHandler(request: Request) {
	const [bad, body] = await readDetectionJson(request);
	if (bad) return bad;
	return withDetectionScope(request, (scope) => createRuleChange(scope, body), 201);
}

export const GET = withRouteAccess("collector.read", GETHandler);
export const POST = withRouteAccess("rule_engine.configure", POSTHandler);
