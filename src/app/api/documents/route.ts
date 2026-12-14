import prisma from "@/lib/prisma";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { tenantGrants } from "@/lib/platform/agent-gateway/grants";
import { listDocumentSources } from "@/lib/platform/connectors/documents/source";
import { adminContext } from "../agent-access/shared";

export const dynamic = "force-dynamic";

// GET /api/documents — the tenant's document connectors, its agents, and which
// folders each agent has been granted on each source.

async function GETHandler(request: Request) {
	const ctx = await adminContext(request);
	if (ctx.denied) return ctx.denied;
	const [sources, grants, agents] = await Promise.all([
		listDocumentSources(ctx.tenantId),
		tenantGrants(ctx.tenantId, "documents"),
		prisma.agentIdentity.findMany({
			where: { databaseConfigId: ctx.tenantId },
			select: { id: true, name: true, revokedAt: true },
			orderBy: { name: "asc" },
		}),
	]);
	return Response.json({
		data: {
			sources,
			grants,
			agents: agents.map((a) => ({ id: a.id, name: a.name, revoked: !!a.revokedAt })),
		},
	});
}

export const GET = withCurrentOrganisationPermission("agent_access:read", GETHandler);
