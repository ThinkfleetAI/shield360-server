import { withRouteAccess } from "@/lib/access/route-access";
import { leastPrivilege } from "@/lib/platform/agent-gateway/least-privilege";
import { adminContext } from "../shared";

export const dynamic = "force-dynamic";

// GET /api/agent-access/least-privilege — access each live agent holds and has
// not used in the review period: idle agents, unused grants, unused tools, and
// grants to every tool of a service. Read-only; revoking stays a deliberate
// action on the agent itself.

async function GETHandler(request: Request) {
	const ctx = await adminContext(request);
	if (ctx.denied) return ctx.denied;
	return Response.json({ data: await leastPrivilege(ctx.tenantId) });
}

export const GET = withRouteAccess("agent_access.read", GETHandler);
