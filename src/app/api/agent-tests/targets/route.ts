import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { agentTestsContext } from "@/lib/agent-tests/context";
import { createTarget, listTargets } from "@/lib/agent-tests/targets";
import { errorResponse, readJson, requireVaultAccessFor } from "../shared";

export const dynamic = "force-dynamic";

// GET  /api/agent-tests/targets — what this project's suites can run against.
// POST /api/agent-tests/targets — add one. A target that names vault keys
//      also needs the permission to use stored secrets.

async function GETHandler(request: Request) {
	const context = await agentTestsContext(request);
	if (context.denied) return context.denied;
	try {
		return Response.json({ data: await listTargets(context) });
	} catch (error) {
		return errorResponse(error);
	}
}

async function POSTHandler(request: Request) {
	const parsed = await readJson(request);
	if (parsed.error) return parsed.error;
	const denied = await requireVaultAccessFor(parsed.body.settings, request);
	if (denied) return denied;
	const context = await agentTestsContext(request);
	if (context.denied) return context.denied;
	try {
		return Response.json({ data: await createTarget(context, parsed.body) }, { status: 201 });
	} catch (error) {
		return errorResponse(error);
	}
}

export const GET = withRouteAccess("agent_tests.read", GETHandler);
export const POST = withAudit(withRouteAccess("agent_tests.manage", POSTHandler));
