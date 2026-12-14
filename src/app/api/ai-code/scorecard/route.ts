import { withRouteAccess } from "@/lib/access/route-access";
import { collectorReadError } from "@/lib/platform/collector/read-context";
import { scorecardAiCode, windowFrom } from "@/lib/platform/ai-code/queries";
import { aiCodeRequestContext } from "../context";

export const dynamic = "force-dynamic";

// POST /api/ai-code/scorecard — rework rate by vendor, model and permission mode.

async function POSTHandler(request: Request) {
	const context = await aiCodeRequestContext(request);
	if (context.denied) return context.denied;
	try {
		const data = await scorecardAiCode(context.tenantId!, windowFrom(context.body));
		return Response.json({ data });
	} catch (err) {
		return collectorReadError(err);
	}
}

export const POST = withRouteAccess("ai_code.read", POSTHandler, { requireDbConfig: true });
