import { withRouteAccess } from "@/lib/access/route-access";
import getMessage from "@/constants/messages";
import { readSavedViewJson, SavedViewError, withSavedViewScope } from "@/lib/platform/saved-views/scope";
import { parseFunnelDefinition, parseFunnelWindow } from "@/lib/platform/traces/funnel";
import { runFunnel } from "@/lib/platform/traces/funnel-read";
import { funnelProblem } from "@/lib/platform/traces/funnel-store";

export const dynamic = "force-dynamic";

// SHIELD: trace funnels — run one (a read: nothing is saved).
// POST /api/telemetry/traces/funnels/run — { definition: { steps }, window: { range } | { start, end } }
// Answers each step's traces, conversion, drop-off, time from the previous
// step (p50/p95) and example traces. One bounded ClickHouse query.

async function POSTHandler(request: Request) {
	const body = await readSavedViewJson(request);
	if (!body) return Response.json({ err: getMessage().MALFORMED_INPUTS }, { status: 400 });
	let parsed: { def: ReturnType<typeof parseFunnelDefinition>; window: ReturnType<typeof parseFunnelWindow> };
	try {
		parsed = { def: parseFunnelDefinition(body.definition), window: parseFunnelWindow(body.window) };
	} catch (err) {
		return Response.json({ err: funnelProblem(err) || getMessage().TRACE_FUNNEL_INVALID }, { status: 400 });
	}
	return withSavedViewScope(
		request,
		async (scope) => {
			try {
				return await runFunnel(scope, parsed.def, parsed.window, request.signal);
			} catch (err) {
				if (err instanceof SavedViewError) throw err;
				throw new SavedViewError(getMessage().TRACE_FUNNEL_FAILED, 503);
			}
		},
		200,
		getMessage().TRACE_FUNNEL_FAILED
	);
}

export const POST = withRouteAccess("traces.read", POSTHandler, { requireDbConfig: true });
