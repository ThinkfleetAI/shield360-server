import { withRouteAccess } from "@/lib/access/route-access";
import { readFlagJson, readOptionalFlagJson, routeParam, withFlagScope } from "@/lib/platform/flags/scope";
import { deleteAutomation, setAutomationEnabled } from "@/lib/platform/flags/automations";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: feature flags — one automation. PATCH { enabled, changeComment? }; DELETE removes it.

type Context = { params?: Record<string, string> | Promise<Record<string, string>> };

async function PATCHHandler(request: Request, context: Context) {
	const [bad, body] = await readFlagJson(request);
	if (bad) return bad;
	const id = await routeParam(context);
	return withFlagScope(request, (scope) => setAutomationEnabled(scope, id, body));
}

async function DELETEHandler(request: Request, context: Context) {
	const [bad, body] = await readOptionalFlagJson(request);
	if (bad) return bad;
	const id = await routeParam(context);
	return withFlagScope(request, (scope) => deleteAutomation(scope, id, body));
}

export const PATCH = withResolvedParams(withRouteAccess("flags.manage", PATCHHandler));
export const DELETE = withResolvedParams(withRouteAccess("flags.manage", DELETEHandler));
