import { withRouteAccess } from "@/lib/access/route-access";
import { readFlagJson, routeParam, withFlagScope } from "@/lib/platform/flags/scope";
import { archiveFlagChange } from "@/lib/platform/flags/changes";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: feature flags — POST /api/flags/[id]/archive. Archives the flag (SDKs stop receiving it; it is switched off) or restores it: { archived: boolean, changeComment? }.
// Under change control: a freeze answers 423, and with approval required the
// change waits for a second person (202).

type Context = { params?: Record<string, string> | Promise<Record<string, string>> };

async function POSTHandler(request: Request, context: Context) {
	const [bad, body] = await readFlagJson(request);
	if (bad) return bad;
	const id = await routeParam(context);
	return withFlagScope(request, (scope) => archiveFlagChange(scope, id, body));
}

export const POST = withResolvedParams(withRouteAccess("flags.manage", POSTHandler));
