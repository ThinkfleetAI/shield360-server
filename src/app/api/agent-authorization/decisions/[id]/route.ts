import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { getDecision } from "@/lib/platform/agent-authorization/log";
import { ID, NO_STORE, authzRouteContext } from "@/lib/platform/agent-authorization/route-context";
import { explainDecision } from "@/lib/platform/agent-authorization/simulate";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: agent authorization — "why was this denied?"
//
// GET /api/agent-authorization/decisions/:id — the decision as logged, what
// its reason means, what would allow it, and how the same request is decided
// now. A decision of another environment is not found.

type Context = { params: { id: string } };

async function GETHandler(request: Request, { params }: Context) {
	const m = getMessage();
	if (!ID.test(params.id)) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	const ctx = await authzRouteContext(request);
	if (ctx.denied) return ctx.denied;
	const row = await getDecision(ctx.tenantId, params.id);
	if (!row) return Response.json({ err: m.AGENT_AUTHZ_AGENT_NOT_FOUND }, { status: 404 });
	return Response.json({ data: await explainDecision(ctx.tenantId, row) }, { headers: NO_STORE });
}

export const GET = withResolvedParams(withRouteAccess("agent_authorization.read", GETHandler, { requireDbConfig: true }));
