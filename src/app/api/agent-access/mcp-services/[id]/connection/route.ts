import { withAudit } from "@/lib/audit/route";
import { withRouteAccess } from "@/lib/access/route-access";
import { disconnectUser } from "@/lib/platform/agent-gateway/user-oauth";
import getMessage from "@/constants/messages";
import { adminContext } from "../../../shared";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: per-person OAuth.
// DELETE /api/agent-access/mcp-services/:id/connection — disconnect the
// signed-in person's own account. Never anyone else's.

type Context = { params: { id: string } };

async function DELETEHandler(request: Request, { params }: Context) {
	const ctx = await adminContext(request);
	if (ctx.denied) return ctx.denied;
	return (await disconnectUser(ctx.tenantId, ctx.userId, params.id))
		? Response.json({ data: { id: params.id } })
		: Response.json({ err: getMessage().GATEWAY_USER_OAUTH_NO_CONNECTION }, { status: 404 });
}

export const DELETE = withResolvedParams(withAudit(withRouteAccess("agent_access.read", DELETEHandler)));
