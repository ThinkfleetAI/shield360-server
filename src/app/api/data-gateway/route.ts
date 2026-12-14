import prisma from "@/lib/prisma";
import { withRouteAccess } from "@/lib/access/route-access";
import { NO_STORE, routeContext } from "@/lib/platform/data-gateway/route-context";
import { listAccess, listAuthorizations, listDictionary } from "@/lib/platform/data-gateway/store";

export const dynamic = "force-dynamic";

// SHIELD: agent data gateway.
//
// GET /api/data-gateway — the current environment's data dictionary, its
// data authorizations, the agents that can hold one, and the latest access
// records (field names and counts, never values). Reads Shield360's own
// records only: the connected database is not touched.

async function GETHandler(request: Request) {
	const ctx = await routeContext(request);
	if (ctx.denied) return ctx.denied;
	const [dictionary, authorizations, agents, access] = await Promise.all([
		listDictionary(ctx.tenantId),
		listAuthorizations(ctx.tenantId),
		prisma.agentIdentity.findMany({
			where: { databaseConfigId: ctx.tenantId, revokedAt: null },
			select: { id: true, name: true, description: true },
			orderBy: { name: "asc" },
		}),
		listAccess(ctx.tenantId, 50),
	]);
	return Response.json({ data: { dictionary, authorizations, agents, access, canManage: ctx.canManage } }, { headers: NO_STORE });
}

export const GET = withRouteAccess("data_gateway.read", GETHandler, { requireDbConfig: true });
