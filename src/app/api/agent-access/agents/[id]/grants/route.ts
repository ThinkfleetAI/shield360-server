import { withAudit } from "@/lib/audit/route";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { grant, listGrants } from "@/lib/platform/agent-gateway/grants";
import { adminContext, gatewayError } from "../../../shared";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// GET  /api/agent-access/agents/:id/grants — what the agent may use.
// POST /api/agent-access/agents/:id/grants — grant, or change a grant's tools/expiry.

type Context = { params: { id: string } };

async function GETHandler(request: Request, { params }: Context) {
	const ctx = await adminContext(request);
	if (ctx.denied) return ctx.denied;
	return Response.json({ data: await listGrants(ctx.tenantId, params.id) });
}

async function POSTHandler(request: Request, { params }: Context) {
	const ctx = await adminContext(request);
	if (ctx.denied) return ctx.denied;
	try {
		const body = await request.json().catch(() => ({}));
		return Response.json({ data: await grant(ctx.tenantId, ctx.userId, params.id, body) });
	} catch (error) {
		return gatewayError(error);
	}
}

export const GET = withResolvedParams(withCurrentOrganisationPermission("agent_access:read", GETHandler));
export const POST = withResolvedParams(withAudit(withCurrentOrganisationPermission("agent_access:write", POSTHandler)));
