import { withRouteAccess } from "@/lib/access/route-access";
import { agentTestsContext, scopeOf } from "@/lib/agent-tests/context";
import { FINISHED } from "@/lib/agent-tests/runs";
import prisma from "@/lib/prisma";
import { errorResponse, notFound, type RouteContext } from "../../../shared";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// GET /api/agent-tests/ci/runs/:id — a CI run's status, for polling.
//
// `done` is true once the run has finished. A pipeline fails the build when
// `status` is not "passed" or `regressions` is above zero. Failed tests are
// listed by description only; transcripts stay in Shield360.

async function GETHandler(request: Request, { params }: RouteContext) {
	const context = await agentTestsContext(request);
	if (context.denied) return context.denied;
	try {
		if (!/^[A-Za-z0-9_-]{1,64}$/.test(params.id)) return notFound();
		const run = await prisma.agentTestRun.findFirst({
			where: { id: params.id, ...scopeOf(context) },
			include: {
				suite: { select: { name: true } },
				results: { where: { outcome: { not: "pass" } }, select: { description: true, outcome: true }, take: 100 },
			},
		});
		if (!run) return notFound();
		return Response.json({
			data: {
				id: run.id,
				suite: run.suite.name,
				status: run.status,
				done: (FINISHED as readonly string[]).includes(run.status),
				total: run.total,
				passed: run.passed,
				failed: run.failed,
				errored: run.errored,
				passRate: run.passRate,
				regressions: run.regressions,
				regressedTests: run.regressedTests,
				failedTests: run.results,
				error: run.error,
				url: `/agent-tests/runs/${run.id}`,
			},
		});
	} catch (error) {
		return errorResponse(error);
	}
}

export const GET = withResolvedParams(withRouteAccess("agent_tests.run", GETHandler));
