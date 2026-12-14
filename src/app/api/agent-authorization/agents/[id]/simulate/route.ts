import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { ID, NO_STORE, authzError, authzRouteContext } from "@/lib/platform/agent-authorization/route-context";
import { parseSimulateInput, simulate } from "@/lib/platform/agent-authorization/simulate";
import { parseJsonBody } from "@/utils/request-json";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: agent authorization — "what would happen if this agent asked for…?"
//
// POST /api/agent-authorization/agents/:id/simulate
//   { kind: tool | data | model | destination, target, action?, dataClasses?,
//     estimatedCostUsd?, onBehalfOf?, environment? }
//   Runs the decision function the gateways run on the agent's state as it
//   is now. Reads only: nothing is logged or changed, so it is a read.

type Context = { params: { id: string } };

async function POSTHandler(request: Request, { params }: Context) {
	const m = getMessage();
	if (!ID.test(params.id)) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const ctx = await authzRouteContext(request);
	if (ctx.denied) return ctx.denied;
	try {
		return Response.json({ data: await simulate(ctx.tenantId, params.id, parseSimulateInput(parsed.data)) }, { headers: NO_STORE });
	} catch (error) {
		return authzError(error);
	}
}

export const POST = withResolvedParams(withRouteAccess("agent_authorization.read", POSTHandler, { requireDbConfig: true }));
