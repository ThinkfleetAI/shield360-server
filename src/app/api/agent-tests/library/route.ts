import { withRouteAccess } from "@/lib/access/route-access";
import { BUILTIN_SUITES } from "@/lib/agent-tests/builtin";

export const dynamic = "force-dynamic";

// GET /api/agent-tests/library — the built-in policy suites a project can add.

async function GETHandler() {
	return Response.json({
		data: BUILTIN_SUITES.map(({ key, name, description, category, modelGraded, yaml }) => ({ key, name, description, category, modelGraded, yaml })),
	});
}

export const GET = withRouteAccess("agent_tests.read", GETHandler);
