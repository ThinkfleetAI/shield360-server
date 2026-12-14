import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { agentTestsContext } from "@/lib/agent-tests/context";
import { deleteTarget, findTarget, updateTarget } from "@/lib/agent-tests/targets";
import { errorResponse, notFound, readJson, requireVaultAccessFor, type RouteContext } from "../../shared";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// GET    /api/agent-tests/targets/:id
// PUT    /api/agent-tests/targets/:id — replace its settings.
// DELETE /api/agent-tests/targets/:id — suites that used it keep their runs and need a new target.

async function GETHandler(request: Request, { params }: RouteContext) {
	const context = await agentTestsContext(request);
	if (context.denied) return context.denied;
	try {
		const target = await findTarget(context, params.id);
		return target ? Response.json({ data: target }) : notFound();
	} catch (error) {
		return errorResponse(error);
	}
}

async function PUTHandler(request: Request, { params }: RouteContext) {
	const parsed = await readJson(request);
	if (parsed.error) return parsed.error;
	const denied = await requireVaultAccessFor(parsed.body.settings, request);
	if (denied) return denied;
	const context = await agentTestsContext(request);
	if (context.denied) return context.denied;
	try {
		const target = await updateTarget(context, params.id, parsed.body);
		return target ? Response.json({ data: target }) : notFound();
	} catch (error) {
		return errorResponse(error);
	}
}

async function DELETEHandler(request: Request, { params }: RouteContext) {
	const context = await agentTestsContext(request);
	if (context.denied) return context.denied;
	try {
		return (await deleteTarget(context, params.id)) ? Response.json({ data: { id: params.id } }) : notFound();
	} catch (error) {
		return errorResponse(error);
	}
}

export const GET = withResolvedParams(withRouteAccess("agent_tests.read", GETHandler));
export const PUT = withResolvedParams(withAudit(withRouteAccess("agent_tests.manage", PUTHandler)));
export const DELETE = withResolvedParams(withAudit(withRouteAccess("agent_tests.manage", DELETEHandler)));
