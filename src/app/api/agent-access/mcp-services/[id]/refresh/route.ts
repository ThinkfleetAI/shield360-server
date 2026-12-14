import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { refreshCatalog, toPublicResource } from "@/lib/platform/agent-gateway/resources";
import { adminContext, gatewayError } from "../../../shared";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// POST /api/agent-access/mcp-services/:id/refresh — read the service's tools again.

async function POSTHandler(request: Request, { params }: { params: { id: string } }) {
	const ctx = await adminContext(request);
	if (ctx.denied) return ctx.denied;
	try {
		return Response.json({ data: toPublicResource(await refreshCatalog(ctx.tenantId, params.id, undefined, ctx.userId)) });
	} catch (error) {
		return gatewayError(error);
	}
}

export const POST = withResolvedParams(withCurrentOrganisationPermission("agent_access:write", POSTHandler));
