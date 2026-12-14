import { withRouteAccess } from "@/lib/access/route-access";
import { validateSuiteYaml } from "@/lib/agent-tests/validate";
import { readJson } from "../shared";

export const dynamic = "force-dynamic";

// POST /api/agent-tests/validate { config } — checks suite YAML without saving it.

async function POSTHandler(request: Request) {
	const parsed = await readJson(request);
	if (parsed.error) return parsed.error;
	const result = await validateSuiteYaml(parsed.body.config);
	return result.ok
		? Response.json({ data: { ok: true, tests: result.testCount, modelGraded: result.modelGraded } })
		: Response.json({ data: { ok: false, issues: result.issues } });
}

export const POST = withRouteAccess("agent_tests.manage", POSTHandler);
