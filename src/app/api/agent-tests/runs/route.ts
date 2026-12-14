import { withRouteAccess } from "@/lib/access/route-access";
import { agentTestsContext, scopeOf } from "@/lib/agent-tests/context";
import { listRuns } from "@/lib/agent-tests/runs";
import { errorResponse } from "../shared";

export const dynamic = "force-dynamic";

// GET /api/agent-tests/runs?suiteId=&limit= — this project's runs, newest first.

async function GETHandler(request: Request) {
	const context = await agentTestsContext(request);
	if (context.denied) return context.denied;
	try {
		const url = new URL(request.url);
		const suiteId = url.searchParams.get("suiteId") || undefined;
		if (suiteId && !/^[A-Za-z0-9_-]{1,64}$/.test(suiteId)) return Response.json({ data: [] });
		const limit = Number(url.searchParams.get("limit")) || 50;
		return Response.json({ data: await listRuns(scopeOf(context), suiteId, limit) });
	} catch (error) {
		return errorResponse(error);
	}
}

export const GET = withRouteAccess("agent_tests.read", GETHandler);
