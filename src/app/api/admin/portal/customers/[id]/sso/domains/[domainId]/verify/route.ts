import { withAudit } from "@/lib/audit/route";
import { admitLicenseIssuer } from "@/lib/licensing/issuer-access";
import { auditPortalAdmin } from "@/lib/portal/audit";
import { isPortalId, portalError, portalJson, portalNotFound } from "@/lib/portal/http";
import { verifySsoDomain } from "@/lib/portal/sso/config";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: customer portal SSO, super admin side — POST
// /api/admin/portal/customers/[id]/sso/domains/[domainId]/verify. Looks the
// domain's TXT records up and marks it verified when the customer's record
// is there (409 with the expected record when it is not).

type Context = { params: { id: string; domainId: string } | Promise<{ id: string; domainId: string }> };

async function handlePost(request: Request, context: Context) {
	const [refused] = await admitLicenseIssuer();
	if (refused) return refused;
	const { id, domainId } = await context.params;
	if (!isPortalId(id) || !isPortalId(domainId)) return portalNotFound();
	const result = await verifySsoDomain(id, domainId);
	if (!result.ok) return portalError(result.error, result.status);
	await auditPortalAdmin(request, { action: "portal.sso.domain.verify", targetType: "portal_customer", targetId: id, metadata: { domain: result.domain.domain } });
	return portalJson({ data: result.domain });
}

export const POST = withResolvedParams(withAudit(handlePost));
