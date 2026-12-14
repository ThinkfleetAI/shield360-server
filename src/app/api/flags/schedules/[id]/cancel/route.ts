import { withRouteAccess } from "@/lib/access/route-access";
import { routeParam, withFlagScope } from "@/lib/platform/flags/scope";
import { cancelSchedule } from "@/lib/platform/flags/schedules";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: feature flags — POST /api/flags/schedules/[id]/cancel. Stops the steps not yet run.

type Context = { params?: Record<string, string> | Promise<Record<string, string>> };

async function POSTHandler(request: Request, context: Context) {
	const id = await routeParam(context);
	return withFlagScope(request, (scope) => cancelSchedule(scope, id));
}

export const POST = withResolvedParams(withRouteAccess("flags.manage", POSTHandler));
