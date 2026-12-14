import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { agentTestsContext } from "@/lib/agent-tests/context";
import { deleteSuite, findSuite, updateSuite } from "@/lib/agent-tests/suites";
import { validateSuiteYaml } from "@/lib/agent-tests/validate";
import { errorResponse, notFound, readJson, type RouteContext } from "../../shared";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// GET    /api/agent-tests/suites/:id — one suite with its YAML.
// PUT    /api/agent-tests/suites/:id — change it; fields not sent are kept.
// DELETE /api/agent-tests/suites/:id — remove it and its runs.

async function GETHandler(request: Request, { params }: RouteContext) {
	const context = await agentTestsContext(request);
	if (context.denied) return context.denied;
	try {
		const suite = await findSuite(context, params.id);
		return suite ? Response.json({ data: suite }) : notFound();
	} catch (error) {
		return errorResponse(error);
	}
}

async function PUTHandler(request: Request, { params }: RouteContext) {
	const parsed = await readJson(request);
	if (parsed.error) return parsed.error;
	const context = await agentTestsContext(request);
	if (context.denied) return context.denied;
	try {
		const suite = await updateSuite(context, params.id, parsed.body, validateSuiteYaml);
		return suite ? Response.json({ data: suite }) : notFound();
	} catch (error) {
		return errorResponse(error);
	}
}

async function DELETEHandler(request: Request, { params }: RouteContext) {
	const context = await agentTestsContext(request);
	if (context.denied) return context.denied;
	try {
		return (await deleteSuite(context, params.id)) ? Response.json({ data: { id: params.id } }) : notFound();
	} catch (error) {
		return errorResponse(error);
	}
}

export const GET = withResolvedParams(withRouteAccess("agent_tests.read", GETHandler));
export const PUT = withResolvedParams(withAudit(withRouteAccess("agent_tests.manage", PUTHandler)));
export const DELETE = withResolvedParams(withAudit(withRouteAccess("agent_tests.manage", DELETEHandler)));
