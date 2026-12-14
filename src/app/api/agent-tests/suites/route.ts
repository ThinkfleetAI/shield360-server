import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { agentTestsContext } from "@/lib/agent-tests/context";
import { createSuite, listSuites } from "@/lib/agent-tests/suites";
import { validateSuiteYaml } from "@/lib/agent-tests/validate";
import { errorResponse, readJson } from "../shared";

export const dynamic = "force-dynamic";

// GET  /api/agent-tests/suites — this project's suites, each with its latest run.
// POST /api/agent-tests/suites — create one from YAML or from the library
//      ({ builtinKey }). The YAML is validated before anything is saved.

async function GETHandler(request: Request) {
	const context = await agentTestsContext(request);
	if (context.denied) return context.denied;
	try {
		return Response.json({ data: await listSuites(context) });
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
		const suite = await createSuite(context, parsed.body, validateSuiteYaml);
		return Response.json({ data: suite }, { status: 201 });
	} catch (error) {
		return errorResponse(error);
	}
}

export const GET = withRouteAccess("agent_tests.read", GETHandler);
export const POST = withAudit(withRouteAccess("agent_tests.manage", POSTHandler));
