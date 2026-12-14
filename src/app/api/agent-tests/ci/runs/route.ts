import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { agentTestsContext, scopeOf } from "@/lib/agent-tests/context";
import { enqueueRun, processQueue } from "@/lib/agent-tests/runs";
import prisma from "@/lib/prisma";
import { errorResponse, readJson } from "../../shared";

export const dynamic = "force-dynamic";

// POST /api/agent-tests/ci/runs — start a suite from CI.
//
//   Authorization: Bearer <project API key>
//   { "suite": "<suite id or name>", "commit": "<sha>", "branch": "<ref>", "runUrl": "<CI run link>" }
//
// The key's project and environment decide which suites it can reach; its
// creator's role must allow running agent tests. Answers 202 with the run to
// poll at GET /api/agent-tests/ci/runs/:id.

function ciContextOf(body: Record<string, unknown>): Record<string, string> {
	const out: Record<string, string> = {};
	if (typeof body.commit === "string" && /^[0-9a-f]{7,40}$/i.test(body.commit)) out.commit = body.commit.toLowerCase();
	if (typeof body.branch === "string" && /^[\w./-]{1,200}$/.test(body.branch)) out.branch = body.branch;
	if (typeof body.runUrl === "string" && body.runUrl.length <= 500) {
		try {
			const url = new URL(body.runUrl);
			if (url.protocol === "https:" && !url.username && !url.password) out.runUrl = url.toString();
		} catch {
			// Not a link; left out.
		}
	}
	return out;
}

async function POSTHandler(request: Request) {
	const parsed = await readJson(request);
	if (parsed.error) return parsed.error;
	const reference = parsed.body.suite ?? parsed.body.suiteId;
	if (typeof reference !== "string" || !reference.trim() || reference.length > 120) {
		return Response.json({ err: getMessage().AGENT_TESTS_CI_SUITE_REQUIRED }, { status: 400 });
	}
	const context = await agentTestsContext(request);
	if (context.denied) return context.denied;
	try {
		const suite = await prisma.agentTestSuite.findFirst({
			where: { ...scopeOf(context), OR: [{ id: reference.trim() }, { name: reference.trim() }] },
		});
		if (!suite) return Response.json({ err: getMessage().AGENT_TESTS_NOT_FOUND }, { status: 404 });
		const ciContext = ciContextOf(parsed.body);
		const { run, created } = await enqueueRun({ suite, trigger: "ci", requestedBy: context.via === "apiKey" ? "api-key" : context.userId, ciContext });
		await recordAuditEvent({
			action: "agent-tests.run.create",
			targetType: "agent-test-run",
			targetId: run.id,
			metadata: { tenantId: context.databaseConfigId, suiteId: suite.id, trigger: "ci", created, ...ciContext },
		}).catch(() => undefined);
		void processQueue().catch(() => undefined);
		return Response.json(
			{ data: { runId: run.id, status: run.status, created, statusUrl: `/api/agent-tests/ci/runs/${run.id}`, url: `/agent-tests/runs/${run.id}` } },
			{ status: 202 }
		);
	} catch (error) {
		return errorResponse(error);
	}
}

export const POST = withRouteAccess("agent_tests.run", POSTHandler);
