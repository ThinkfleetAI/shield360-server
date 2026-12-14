import { withRouteAccess } from "@/lib/access/route-access";
import { readFlagJson, readOptionalFlagJson, routeParam, withFlagScope } from "@/lib/platform/flags/scope";
import { segmentChange } from "@/lib/platform/flags/segments";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: feature flags — one segment of the caller's current environment.
//
// PATCH  — its name, description or conditions (the key never changes).
// DELETE — removes it; refused (409) while a flag names it. Body optional: { changeComment? }.
// Both under change control.

type Context = { params?: Record<string, string> | Promise<Record<string, string>> };

async function PATCHHandler(request: Request, context: Context) {
	const [bad, body] = await readFlagJson(request);
	if (bad) return bad;
	const id = await routeParam(context);
	return withFlagScope(request, (scope) => segmentChange(scope, "update", id, body));
}

async function DELETEHandler(request: Request, context: Context) {
	const [bad, body] = await readOptionalFlagJson(request);
	if (bad) return bad;
	const id = await routeParam(context);
	return withFlagScope(request, (scope) => segmentChange(scope, "delete", id, body));
}

export const PATCH = withResolvedParams(withRouteAccess("flags.manage", PATCHHandler));
export const DELETE = withResolvedParams(withRouteAccess("flags.manage", DELETEHandler));
