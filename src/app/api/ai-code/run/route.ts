import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { walkProjectNow } from "@/lib/platform/ai-code/run";
import { consoleLog } from "@/utils/log";
import { aiCodeRequestContext } from "../context";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

// POST /api/ai-code/run — walks every connected repository of the current
// project and environment now, rather than waiting for the schedule.

async function POSTHandler(request: Request) {
	const context = await aiCodeRequestContext(request);
	if (context.denied) return context.denied;
	try {
		const data = await walkProjectNow(context.projectId!, context.environment!);
		return Response.json({ data });
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		consoleLog(`AI code walk failed: ${message}`);
		return Response.json({ err: getMessage().AI_CODE_RUN_FAILED }, { status: 500 });
	}
}

export const POST = withAudit(withRouteAccess("ai_code.run", POSTHandler, { requireDbConfig: true }));
