import { withAudit } from "@/lib/audit/route";
import { admitLicenseIssuer } from "@/lib/licensing/issuer-access";
import { auditPortalAdmin } from "@/lib/portal/audit";
import { isPortalId, portalError, portalJson, portalNotFound } from "@/lib/portal/http";
import { removeSsoDomain } from "@/lib/portal/sso/config";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: customer portal SSO, super admin side — DELETE
// /api/admin/portal/customers/[id]/sso/domains/[domainId]. The last verified
// domain cannot go while SSO is enforced.

type Context = { params: { id: string; domainId: string } | Promise<{ id: string; domainId: string }> };

async function handleDelete(request: Request, context: Context) {
	const [refused] = await admitLicenseIssuer();
	if (refused) return refused;
	const { id, domainId } = await context.params;
	if (!isPortalId(id) || !isPortalId(domainId)) return portalNotFound();
	const result = await removeSsoDomain(id, domainId);
	if (!result.ok) return portalError(result.error, result.status);
	await auditPortalAdmin(request, { action: "portal.sso.domain.remove", targetType: "portal_customer", targetId: id, metadata: { domainId } });
	return portalJson({ data: { removed: true } });
}

export const DELETE = withResolvedParams(withAudit(handleDelete));
