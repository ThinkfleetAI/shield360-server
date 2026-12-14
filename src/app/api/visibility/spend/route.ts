import { withRouteAccess } from "@/lib/access/route-access";
import { SPEND_DIMENSIONS, SpendDimension, getCollectorSpend } from "@/lib/platform/collector/cost";
import { parseWindow } from "@/lib/platform/collector/queries";
import {
	collectorReadError,
	collectorRequestContext,
} from "@/lib/platform/collector/read-context";

export const dynamic = "force-dynamic";

// POST /api/visibility/spend
//
// What AI cost over the window, and what it would have cost at API rates.
// `dimension` groups the breakdown by person, machine, tool, model, project or
// plan; omit it for totals only.

function dimensionOf(body: unknown): SpendDimension | undefined {
	const requested = (body as { dimension?: unknown })?.dimension;
	if (typeof requested !== "string") return undefined;
	return requested in SPEND_DIMENSIONS ? (requested as SpendDimension) : undefined;
}

async function POSTHandler(request: Request) {
	const context = await collectorRequestContext(request);
	if (context.denied) return context.denied;
	const [rangeErr, window] = parseWindow(context.body);
	if (rangeErr || !window) return Response.json({ err: rangeErr }, { status: 400 });

	try {
		const report = await getCollectorSpend(
			window,
			context.tenantId!,
			dimensionOf(context.body)
		);
		return Response.json({ data: [report] });
	} catch (err) {
		return collectorReadError(err);
	}
}

export const POST = withRouteAccess("costs.read", POSTHandler, { requireDbConfig: true });
