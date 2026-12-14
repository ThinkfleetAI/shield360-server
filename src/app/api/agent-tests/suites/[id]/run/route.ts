import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { agentTestsContext } from "@/lib/agent-tests/context";
import { enqueueRun, processQueue } from "@/lib/agent-tests/runs";
import { findSuite } from "@/lib/agent-tests/suites";
import { errorResponse, notFound, type RouteContext } from "../../../shared";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// POST /api/agent-tests/suites/:id/run — queue a run now. It starts in the
// background as soon as there is room; the answer names the run to follow.

async function POSTHandler(request: Request, { params }: RouteContext) {
	const context = await agentTestsContext(request);
	if (context.denied) return context.denied;
	try {
		const suite = await findSuite(context, params.id);
		if (!suite) return notFound();
		const { run, created } = await enqueueRun({ suite, trigger: "manual", requestedBy: context.userId });
		void processQueue().catch(() => undefined);
		return Response.json({ data: { id: run.id, status: run.status, created } }, { status: created ? 202 : 200 });
	} catch (error) {
		return errorResponse(error);
	}
}

export const POST = withResolvedParams(withAudit(withRouteAccess("agent_tests.run", POSTHandler)));
