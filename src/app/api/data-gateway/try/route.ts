import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { withRouteAccess } from "@/lib/access/route-access";
import { NO_STORE, routeContext } from "@/lib/platform/data-gateway/route-context";
import { runGovernedQuery } from "@/lib/platform/data-gateway/run";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: agent data gateway — "Try it".
//
// POST /api/data-gateway/try { agentId, query }
//
// Runs one governed query exactly as the agent would through the MCP gateway
// (same planner, same authorization, same masking), as a read: the connected
// database is only ever read, at most LIMITS.tryItMaxRows rows. The one thing
// it writes is the access record every governed read leaves (field names and
// counts, never values), marked as a try-it run by the signed-in person. In
// the public demo that record lives in the demo environment and is cleared by
// the nightly reset (scripts/demo/lib/postgres.js DEMO_TABLES).

async function POSTHandler(request: Request) {
	const m = getMessage();
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const ctx = await routeContext(request);
	if (ctx.denied) return ctx.denied;
	const body = (parsed.data || {}) as { agentId?: unknown; query?: unknown };
	const agentId = typeof body.agentId === "string" ? body.agentId.slice(0, 64) : "";
	if (!agentId || !body.query || typeof body.query !== "object") return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	// The agent must be this environment's own, and still active.
	const agent = await prisma.agentIdentity.findFirst({ where: { id: agentId, databaseConfigId: ctx.tenantId, revokedAt: null }, select: { id: true, name: true } });
	if (!agent) return Response.json({ err: m.DATA_GATEWAY_NOT_FOUND }, { status: 404 });
	const answer = await runGovernedQuery(
		{ tenantId: ctx.tenantId, agentId: agent.id, agentName: agent.name, channel: "try_it", userId: ctx.userId },
		body.query
	);
	return Response.json({ data: answer }, { headers: NO_STORE });
}

export const POST = withRouteAccess("data_gateway.read", POSTHandler, { requireDbConfig: true });
