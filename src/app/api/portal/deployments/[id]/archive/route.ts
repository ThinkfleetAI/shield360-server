import { admitPortal } from "@/lib/portal/access";
import { auditPortal } from "@/lib/portal/audit";
import { archiveDeployment } from "@/lib/portal/deployments";
import { isPortalId, portalJson, portalNotFound } from "@/lib/portal/http";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: customer portal — POST /api/portal/deployments/[id]/archive.
// Frees a slot under maxDeployments. Licences already issued keep working
// until they expire. Another customer's deployment is "not found".

type Context = { params: { id: string } | Promise<{ id: string }> };

async function POSTRoute(request: Request, context: Context) {
	const [refused, principal] = await admitPortal(request);
	if (refused) return refused;
	const { id } = await context.params;
	if (!isPortalId(id)) return portalNotFound();
	const deployment = await archiveDeployment(principal.customer.id, id);
	if (!deployment) return portalNotFound();
	await auditPortal(request, principal, { action: "portal.deployment.archive", targetType: "portal_deployment", targetId: deployment.id, metadata: { deploymentId: deployment.deploymentId } });
	return portalJson({ data: deployment });
}

// SHIELD: Next.js 15 — params arrive as a promise (lib/next/route-params.ts).
export const POST = withResolvedParams(POSTRoute);
