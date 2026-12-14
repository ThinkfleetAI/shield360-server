import { withRouteAccess } from "@/lib/access/route-access";
import { agentTestsContext, scopeOf } from "@/lib/agent-tests/context";
import { latestSummary, passRateSeries } from "@/lib/agent-tests/summary";
import { errorResponse } from "../shared";

export const dynamic = "force-dynamic";

// GET /api/agent-tests/summary?days=&suiteId= — the latest pass rate and the
// pass rate of every finished run in the window, for the chart.

async function GETHandler(request: Request) {
	const context = await agentTestsContext(request);
	if (context.denied) return context.denied;
	try {
		const url = new URL(request.url);
		const suiteId = url.searchParams.get("suiteId") || undefined;
		const days = Number(url.searchParams.get("days")) || 30;
		const [summary, series] = await Promise.all([
			latestSummary(context.databaseConfigId),
			passRateSeries(scopeOf(context), { suiteId: suiteId && /^[A-Za-z0-9_-]{1,64}$/.test(suiteId) ? suiteId : undefined, days }),
		]);
		return Response.json({ data: { summary, series } });
	} catch (error) {
		return errorResponse(error);
	}
}

export const GET = withRouteAccess("agent_tests.read", GETHandler);
