import { withRouteAccess } from "@/lib/access/route-access";
import { readFlagJson, withFlagScope } from "@/lib/platform/flags/scope";
import { automationOptions, createAutomation, listAutomations } from "@/lib/platform/flags/automations";

export const dynamic = "force-dynamic";

// SHIELD: feature flags — automatic flips of the caller's current environment.
//
// GET  /api/flags/automations — every automation, and the budgets and detection rules it may watch.
// POST /api/flags/automations — { flagId, name, triggerType: budget|detection, budgetId+threshold | detectionRuleId,
//      action, enabled?, cooldownMinutes?, changeComment? }. Firing goes through change control.

async function GETHandler(request: Request) {
	return withFlagScope(request, async (scope) => ({
		automations: await listAutomations(scope.databaseConfigId),
		options: scope.canManage ? await automationOptions(scope) : { budgets: [], detectionRules: [] },
		canManage: scope.canManage,
	}));
}

async function POSTHandler(request: Request) {
	const [bad, body] = await readFlagJson(request);
	if (bad) return bad;
	return withFlagScope(request, (scope) => createAutomation(scope, body), 201);
}

export const GET = withRouteAccess("flags.read", GETHandler);
export const POST = withRouteAccess("flags.manage", POSTHandler);
