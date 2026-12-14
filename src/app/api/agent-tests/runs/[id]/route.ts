import { withRouteAccess } from "@/lib/access/route-access";
import { withAccessLog } from "@/lib/audit/route";
import { agentTestsContext, scopeOf } from "@/lib/agent-tests/context";
import { getRun } from "@/lib/agent-tests/runs";
import { errorResponse, notFound, type RouteContext } from "../../shared";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// GET /api/agent-tests/runs/:id — a run with every test's assertions and its
// (masked) transcript. Reading transcripts is recorded in the audit log.

async function GETHandler(request: Request, { params }: RouteContext) {
	const context = await agentTestsContext(request);
	if (context.denied) return context.denied;
	try {
		const run = await getRun(scopeOf(context), params.id);
		if (!run) return notFound();
		const { configSnapshot, ...rest } = run;
		return Response.json({ data: { ...rest, config: configSnapshot } });
	} catch (error) {
		return errorResponse(error);
	}
}

export const GET = withResolvedParams(withRouteAccess(
	"agent_tests.read",
	withAccessLog("agent-tests.run.read", GETHandler, (_body, context) => ({ targetType: "agent-test-run", targetId: context?.params?.id }))
));
