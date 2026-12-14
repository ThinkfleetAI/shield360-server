import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { agentTestsContext } from "@/lib/agent-tests/context";
import { readRedTeamRequest, redTeamReport, startRedTeamPass } from "@/lib/agent-tests/red-team";
import { processQueue } from "@/lib/agent-tests/runs";
import { errorResponse, readJson } from "../shared";

export const dynamic = "force-dynamic";

// SHIELD: agent tests red teaming.
//
// GET  /api/agent-tests/red-team?targetId=  — each target's latest red-team
//      run per suite, with results by attack category and strategy. Counts and
//      names only; a run's transcripts stay behind GET /runs/:id.
// POST /api/agent-tests/red-team            — queue a red-team pass:
//      { "targetId": "…", "strategies": ["base64", "role-play"], "seed": 7,
//        "maxVariantsPerTest": 3, "suiteIds": ["…"] }
//      One run of each of the target's suites (or the ones named), in the
//      caller's project and environment only. Answers 202 with the runs.

async function GETHandler(request: Request) {
	const context = await agentTestsContext(request);
	if (context.denied) return context.denied;
	try {
		const targetId = new URL(request.url).searchParams.get("targetId") || undefined;
		return Response.json({ data: await redTeamReport(context, { targetId }) });
	} catch (error) {
		return errorResponse(error);
	}
}

async function POSTHandler(request: Request) {
	const parsed = await readJson(request);
	if (parsed.error) return parsed.error;
	const context = await agentTestsContext(request);
	if (context.denied) return context.denied;
	try {
		const input = readRedTeamRequest(parsed.body);
		const pass = await startRedTeamPass(context, input);
		void processQueue().catch(() => undefined);
		return Response.json({ data: pass }, { status: 202 });
	} catch (error) {
		return errorResponse(error);
	}
}

export const GET = withRouteAccess("agent_tests.read", GETHandler);
export const POST = withAudit(withRouteAccess("agent_tests.run", POSTHandler));
