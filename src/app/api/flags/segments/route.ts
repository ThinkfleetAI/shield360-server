import { withRouteAccess } from "@/lib/access/route-access";
import { readFlagJson, withFlagScope } from "@/lib/platform/flags/scope";
import { listSegments, segmentChange } from "@/lib/platform/flags/segments";

export const dynamic = "force-dynamic";

// SHIELD: feature flags — segments of the caller's current environment.
//
// GET  /api/flags/segments — every segment, with the flags that name it.
// POST /api/flags/segments — add one: { key, name, description?, conditions, changeComment? }.
//      Under change control: a freeze answers 423, approval required answers 202.

async function GETHandler(request: Request) {
	return withFlagScope(request, async (scope) => ({ segments: await listSegments(scope.databaseConfigId), canManage: scope.canManage }));
}

async function POSTHandler(request: Request) {
	const [bad, body] = await readFlagJson(request);
	if (bad) return bad;
	return withFlagScope(request, (scope) => segmentChange(scope, "create", null, body), 201);
}

export const GET = withRouteAccess("flags.read", GETHandler);
export const POST = withRouteAccess("flags.manage", POSTHandler);
