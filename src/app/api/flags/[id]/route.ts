import { withRouteAccess } from "@/lib/access/route-access";
import { readFlagJson, routeParam, withFlagScope } from "@/lib/platform/flags/scope";
import { getFlag } from "@/lib/platform/flags/store";
import { updateFlagChange } from "@/lib/platform/flags/changes";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: one feature flag of the caller's current environment.
//
// GET   — the flag and its version history.
// PATCH — any of its name, description, type, variations, off variation,
//         rules, fallthrough and app; what is left out keeps its value. The
//         key never changes; switching it on or off and archiving have their
//         own routes. A change may carry `changeComment` (change control).

type Context = { params?: Record<string, string> | Promise<Record<string, string>> };

async function GETHandler(request: Request, context: Context) {
	const id = await routeParam(context);
	return withFlagScope(request, async (scope) => ({ ...(await getFlag(scope.databaseConfigId, id)), canManage: scope.canManage }));
}

async function PATCHHandler(request: Request, context: Context) {
	const [bad, body] = await readFlagJson(request);
	if (bad) return bad;
	const id = await routeParam(context);
	return withFlagScope(request, (scope) => updateFlagChange(scope, id, body));
}

export const GET = withResolvedParams(withRouteAccess("flags.read", GETHandler));
export const PATCH = withResolvedParams(withRouteAccess("flags.manage", PATCHHandler));
