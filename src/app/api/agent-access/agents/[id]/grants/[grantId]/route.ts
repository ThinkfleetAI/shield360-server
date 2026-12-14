import { withAudit } from "@/lib/audit/route";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { revokeGrant } from "@/lib/platform/agent-gateway/grants";
import { adminContext } from "../../../../shared";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// DELETE /api/agent-access/agents/:id/grants/:grantId — takes effect on the
// agent's very next call.

async function DELETEHandler(request: Request, { params }: { params: { id: string; grantId: string } }) {
	const ctx = await adminContext(request);
	if (ctx.denied) return ctx.denied;
	return (await revokeGrant(ctx.tenantId, params.id, params.grantId))
		? Response.json({ data: { id: params.grantId } })
		: Response.json({ err: "Grant not found." }, { status: 404 });
}

export const DELETE = withResolvedParams(withAudit(withCurrentOrganisationPermission("agent_access:write", DELETEHandler)));
