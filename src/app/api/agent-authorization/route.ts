import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import prisma from "@/lib/prisma";
import { listElevations } from "@/lib/platform/agent-authorization/elevation";
import { listDecisions } from "@/lib/platform/agent-authorization/log";
import { agentList, peopleOf, possibleOwners } from "@/lib/platform/agent-authorization/overview";
import { NO_STORE, authzRouteContext } from "@/lib/platform/agent-authorization/route-context";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// SHIELD: agent authorization.
//
// GET /api/agent-authorization — the current environment's agents with their
// owner, purpose, risk, review and kill switch state, the open elevation
// requests, the latest decisions, and what the caller may do. For someone who
// may manage: the members who may own an agent and the services that may be
// granted. Auditors read it (lib/auditor/policy.ts) and change nothing.

async function GETHandler(request: Request) {
	const ctx = await authzRouteContext(request);
	if (ctx.denied) return ctx.denied;
	try {
		const [list, elevations, decisions, owners, services] = await Promise.all([
			agentList(ctx.tenantId),
			listElevations(ctx.tenantId, { limit: 100 }),
			listDecisions(ctx.tenantId, { limit: 100 }),
			ctx.canManage ? possibleOwners(ctx.tenantId) : Promise.resolve([]),
			ctx.canManage
				? prisma.toolResource.findMany({ where: { databaseConfigId: ctx.tenantId }, select: { id: true, name: true, slug: true }, orderBy: { name: "asc" } })
				: Promise.resolve([]),
		]);
		const people = { ...list.people, ...(await peopleOf(ctx.tenantId, [...elevations.flatMap((e) => [e.requesterUserId, e.reviewerUserId, e.onBehalfOfAssertedUserId]), ...decisions.map((d) => d.onBehalfOfUserId)])) };
		return Response.json(
			{
				data: {
					...list,
					people,
					elevations,
					decisions,
					owners,
					services,
					userId: ctx.userId,
					canManage: ctx.canManage,
					canReview: ctx.canReview,
					canApprove: ctx.canApprove,
				},
			},
			{ headers: NO_STORE }
		);
	} catch (err) {
		consoleLog(`Agent authorization could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: getMessage().AGENT_AUTHZ_LOAD_FAILED }, { status: 500 });
	}
}

export const GET = withRouteAccess("agent_authorization.read", GETHandler, { requireDbConfig: true });
