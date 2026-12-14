import { withRouteAccess } from "@/lib/access/route-access";
import { readFlagJson, withFlagScope } from "@/lib/platform/flags/scope";
import { listFlags } from "@/lib/platform/flags/store";
import { createFlagChange } from "@/lib/platform/flags/changes";

export const dynamic = "force-dynamic";

// SHIELD: feature flags of the caller's current project and environment.
//
// GET  /api/flags — every flag (archived ones too), and whether the caller may change them.
// POST /api/flags — add a flag. Validated on the server; the environment is
//      never taken from the body. Under change control: a freeze answers 423,
//      and with approval required the flag waits for a second person (202).

async function GETHandler(request: Request) {
	return withFlagScope(request, async (scope) => ({ flags: await listFlags(scope.databaseConfigId), canManage: scope.canManage }));
}

async function POSTHandler(request: Request) {
	const [bad, body] = await readFlagJson(request);
	if (bad) return bad;
	return withFlagScope(request, (scope) => createFlagChange(scope, body), 201);
}

export const GET = withRouteAccess("flags.read", GETHandler);
export const POST = withRouteAccess("flags.manage", POSTHandler);
