import { withRouteAccess } from "@/lib/access/route-access";
import { readFlagJson, withFlagScope } from "@/lib/platform/flags/scope";
import { createExperiment, listExperiments } from "@/lib/platform/flags/experiments";

export const dynamic = "force-dynamic";

// SHIELD: feature flags — experiments of the caller's current environment.
//
// GET  /api/flags/experiments — every experiment.
// POST /api/flags/experiments — { flagId, name, hypothesis?, metric, controlVariation, minSample? }.

async function GETHandler(request: Request) {
	return withFlagScope(request, async (scope) => ({ experiments: await listExperiments(scope.databaseConfigId), canManage: scope.canManage }));
}

async function POSTHandler(request: Request) {
	const [bad, body] = await readFlagJson(request);
	if (bad) return bad;
	return withFlagScope(request, (scope) => createExperiment(scope, body), 201);
}

export const GET = withRouteAccess("flags.read", GETHandler);
export const POST = withRouteAccess("flags.manage", POSTHandler);
