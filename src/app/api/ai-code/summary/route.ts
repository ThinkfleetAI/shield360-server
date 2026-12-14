import { withRouteAccess } from "@/lib/access/route-access";
import { collectorReadError } from "@/lib/platform/collector/read-context";
import { summariseAiCode, windowFrom } from "@/lib/platform/ai-code/queries";
import { readAiCodeSettings } from "@/lib/platform/ai-code/settings";
import { aiCodeRequestContext } from "../context";

export const dynamic = "force-dynamic";

// POST /api/ai-code/summary — the figures at the top of the page, for a window.

async function POSTHandler(request: Request) {
	const context = await aiCodeRequestContext(request);
	if (context.denied) return context.denied;
	try {
		const settings = await readAiCodeSettings(context.tenantId!, context.projectId!);
		const data = await summariseAiCode(context.tenantId!, windowFrom(context.body), settings);
		return Response.json({ data });
	} catch (err) {
		return collectorReadError(err);
	}
}

export const POST = withRouteAccess("ai_code.read", POSTHandler, { requireDbConfig: true });
