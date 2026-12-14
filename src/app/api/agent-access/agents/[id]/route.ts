import { withAudit } from "@/lib/audit/route";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { deleteAgent, revokeAgent, rotateAgentToken } from "@/lib/platform/agent-gateway/identity";
import { adminContext, gatewayError } from "../../shared";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// PATCH  /api/agent-access/agents/:id  { action: "rotate" | "revoke" }
//        rotate issues a new token (returned once) and invalidates the old;
//        revoke stops the agent at once, keeping its grants for the record.
// DELETE /api/agent-access/agents/:id  removes the agent and its grants.

type Context = { params: { id: string } };

async function PATCHHandler(request: Request, { params }: Context) {
	const ctx = await adminContext(request);
	if (ctx.denied) return ctx.denied;
	const { action } = (await request.json().catch(() => ({}))) as { action?: string };
	try {
		if (action === "rotate") return Response.json({ data: await rotateAgentToken(ctx.tenantId, params.id) });
		if (action === "revoke") {
			return (await revokeAgent(ctx.tenantId, params.id))
				? Response.json({ data: { id: params.id } })
				: Response.json({ err: "Agent not found or already revoked." }, { status: 404 });
		}
		return Response.json({ err: "Unknown action." }, { status: 400 });
	} catch (error) {
		return gatewayError(error);
	}
}

async function DELETEHandler(request: Request, { params }: Context) {
	const ctx = await adminContext(request);
	if (ctx.denied) return ctx.denied;
	return (await deleteAgent(ctx.tenantId, params.id))
		? Response.json({ data: { id: params.id } })
		: Response.json({ err: "Agent not found." }, { status: 404 });
}

export const PATCH = withResolvedParams(withAudit(withCurrentOrganisationPermission("agent_access:write", PATCHHandler)));
export const DELETE = withResolvedParams(withAudit(withCurrentOrganisationPermission("agent_access:delete", DELETEHandler)));
