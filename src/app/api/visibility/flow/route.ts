import { withRouteAccess } from "@/lib/access/route-access";
import { FLOW_MEASURES, FlowMeasure, getVisibilityFlow } from "@/lib/platform/collector/flow";
import { parseWindow } from "@/lib/platform/collector/queries";
import { collectorRequestContext, collectorReadError } from "@/lib/platform/collector/read-context";
import { subjectOf } from "@/lib/platform/collector/subject";

export const dynamic = "force-dynamic";

// POST /api/visibility/flow — usage as a Sankey: person → tool → model by
// tokens or responses, or person → application by hours.

function measureOf(body: unknown): FlowMeasure {
	const requested = (body as { measure?: unknown })?.measure;
	return FLOW_MEASURES.find((m) => m === requested) ?? "tokens";
}

async function POSTHandler(request: Request) {
	const context = await collectorRequestContext(request);
	if (context.denied) return context.denied;
	const [rangeErr, window] = parseWindow(context.body);
	if (rangeErr || !window) return Response.json({ err: rangeErr }, { status: 400 });

	try {
		const data = await getVisibilityFlow(
			window,
			context.tenantId!,
			measureOf(context.body),
			subjectOf(context.body)
		);
		return Response.json({ data: [data] });
	} catch (err) {
		return collectorReadError(err);
	}
}

export const POST = withRouteAccess("metrics.read", POSTHandler, { requireDbConfig: true });
