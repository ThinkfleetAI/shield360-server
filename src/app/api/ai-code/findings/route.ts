import { withRouteAccess } from "@/lib/access/route-access";
import { collectorReadError } from "@/lib/platform/collector/read-context";
import { listCostFindings, windowFrom } from "@/lib/platform/ai-code/queries";
import { aiCodeRequestContext } from "../context";

export const dynamic = "force-dynamic";

// POST /api/ai-code/findings — expensive patterns in added code, by author.

async function POSTHandler(request: Request) {
	const context = await aiCodeRequestContext(request);
	if (context.denied) return context.denied;
	const body = (context.body || {}) as { repoKey?: unknown; authorKind?: unknown; limit?: unknown };
	try {
		const data = await listCostFindings(context.tenantId!, windowFrom(context.body), {
			repoKey: typeof body.repoKey === "string" ? body.repoKey : undefined,
			authorKind: body.authorKind === "agent" || body.authorKind === "human" ? body.authorKind : undefined,
			limit: Number.isFinite(Number(body.limit)) ? Number(body.limit) : undefined,
		});
		return Response.json({ data });
	} catch (err) {
		return collectorReadError(err);
	}
}

export const POST = withRouteAccess("ai_code.read", POSTHandler, { requireDbConfig: true });
