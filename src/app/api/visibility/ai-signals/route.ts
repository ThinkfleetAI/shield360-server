import { withRouteAccess } from "@/lib/access/route-access";
import { getAiSignals } from "@/lib/platform/collector/ai-signals";
import { parseWindow } from "@/lib/platform/collector/queries";
import { collectorRequestContext, collectorReadError } from "@/lib/platform/collector/read-context";
import { subjectOf } from "@/lib/platform/collector/subject";

export const dynamic = "force-dynamic";

// SHIELD: POST /api/visibility/ai-signals — applications that reached an AI
// service (with the AI hostnames they contacted) and applications with AI
// inference loaded, for the window, optionally narrowed to one person and/or
// computer. A read: it changes nothing.

async function POSTHandler(request: Request) {
	const context = await collectorRequestContext(request);
	if (context.denied) return context.denied;
	const [rangeErr, window] = parseWindow(context.body);
	if (rangeErr || !window) return Response.json({ err: rangeErr }, { status: 400 });

	try {
		const data = await getAiSignals(window, context.tenantId!, subjectOf(context.body));
		return Response.json({ data: [data] });
	} catch (err) {
		return collectorReadError(err);
	}
}

export const POST = withRouteAccess("metrics.read", POSTHandler, { requireDbConfig: true });
