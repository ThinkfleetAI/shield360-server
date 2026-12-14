import { withAudit } from "@/lib/audit/route";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { grant } from "@/lib/platform/agent-gateway/grants";
import { adminContext, gatewayError } from "../../agent-access/shared";

export const dynamic = "force-dynamic";

// POST /api/documents/grants { agentId, sourceId, scopes, expiresAt } — let an
// agent read folders of a document source (or change which). The source must
// be a connector of the caller's own tenant; grant() checks.

async function POSTHandler(request: Request) {
	const ctx = await adminContext(request);
	if (ctx.denied) return ctx.denied;
	try {
		const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
		const agentId = typeof body.agentId === "string" ? body.agentId : "";
		const data = await grant(ctx.tenantId, ctx.userId, agentId, {
			resourceKind: "documents",
			resourceId: body.sourceId,
			scopes: body.scopes,
			scopeLabels: body.scopeLabels,
			expiresAt: body.expiresAt,
		});
		return Response.json({ data });
	} catch (error) {
		return gatewayError(error);
	}
}

export const POST = withAudit(withCurrentOrganisationPermission("agent_access:write", POSTHandler));
