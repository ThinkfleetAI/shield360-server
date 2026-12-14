import { withRouteAccess } from "@/lib/access/route-access";
import { routeParam, withFlagScope } from "@/lib/platform/flags/scope";
import { stopExperiment } from "@/lib/platform/flags/experiments";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: feature flags — POST /api/flags/experiments/[id]/stop. Its window ends now; the result stays.

type Context = { params?: Record<string, string> | Promise<Record<string, string>> };

async function POSTHandler(request: Request, context: Context) {
	const id = await routeParam(context);
	return withFlagScope(request, (scope) => stopExperiment(scope, id));
}

export const POST = withResolvedParams(withRouteAccess("flags.manage", POSTHandler));
