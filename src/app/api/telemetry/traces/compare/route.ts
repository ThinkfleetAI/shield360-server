import { withRouteAccess } from "@/lib/access/route-access";
import getMessage from "@/constants/messages";
import { SavedViewError, withSavedViewScope } from "@/lib/platform/saved-views/scope";
import { isTraceIdParam } from "@/lib/platform/traces/compare";
import { compareTraceIds } from "@/lib/platform/traces/funnel-read";

export const dynamic = "force-dynamic";

// SHIELD: trace compare — two traces as one span tree diff.
// GET /api/telemetry/traces/compare?a=<traceId>&b=<traceId>
// GET /api/telemetry/traces/compare?a=<traceId>&baseline=typical — against the
//     service's typical trace (same root operation, nearest the median duration).

async function GETHandler(request: Request) {
	const m = getMessage();
	const params = new URL(request.url).searchParams;
	const a = params.get("a");
	const b = params.get("b");
	const typical = params.get("baseline") === "typical";
	if (!isTraceIdParam(a) || (typical ? b !== null : !isTraceIdParam(b)) || a === b) {
		return Response.json({ err: m.TRACE_COMPARE_INVALID }, { status: 400 });
	}
	return withSavedViewScope(
		request,
		async (scope) => {
			try {
				return await compareTraceIds(scope, a, typical ? null : (b as string));
			} catch (err) {
				if (err instanceof SavedViewError) throw err;
				throw new SavedViewError(m.TRACE_COMPARE_FAILED, 503);
			}
		},
		200,
		m.TRACE_COMPARE_FAILED
	);
}

export const GET = withRouteAccess("traces.read", GETHandler, { requireDbConfig: true });
