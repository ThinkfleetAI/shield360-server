import prisma from "@/lib/prisma";
import { withAudit } from "@/lib/audit/route";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { adminContext } from "../../../agent-access/shared";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// DELETE /api/documents/grants/:grantId — take a document grant away.

async function DELETEHandler(request: Request, { params }: { params: { grantId: string } }) {
	const ctx = await adminContext(request);
	if (ctx.denied) return ctx.denied;
	const { count } = await prisma.agentGrant.deleteMany({
		where: { id: params.grantId, databaseConfigId: ctx.tenantId, resourceKind: "documents" },
	});
	if (!count) return Response.json({ err: "Grant not found." }, { status: 404 });
	return Response.json({ data: { ok: true } });
}

export const DELETE = withResolvedParams(withAudit(withCurrentOrganisationPermission("agent_access:write", DELETEHandler)));
