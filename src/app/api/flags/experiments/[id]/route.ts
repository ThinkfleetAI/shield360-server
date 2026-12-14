import { withRouteAccess } from "@/lib/access/route-access";
import { routeParam, withFlagScope } from "@/lib/platform/flags/scope";
import { experimentResult } from "@/lib/platform/flags/experiments";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: feature flags — GET /api/flags/experiments/[id]: the experiment's
// per-variant result (sample sizes, intervals, the test against the control),
// computed from ClickHouse aggregates now.

type Context = { params?: Record<string, string> | Promise<Record<string, string>> };

async function GETHandler(request: Request, context: Context) {
	const id = await routeParam(context);
	return withFlagScope(request, (scope) => experimentResult(scope, id));
}

export const GET = withResolvedParams(withRouteAccess("flags.read", GETHandler));
