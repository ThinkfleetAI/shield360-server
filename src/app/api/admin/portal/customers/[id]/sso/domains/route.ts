import prisma from "@/lib/prisma";
import { withAudit } from "@/lib/audit/route";
import { admitLicenseIssuer } from "@/lib/licensing/issuer-access";
import { auditPortalAdmin } from "@/lib/portal/audit";
import { isPortalId, portalError, portalJson, portalNotFound, readJsonObject } from "@/lib/portal/http";
import { addSsoDomain } from "@/lib/portal/sso/config";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: customer portal SSO, super admin side — POST
// /api/admin/portal/customers/[id]/sso/domains { domain }. Claims an email
// domain for the customer's SSO; it counts once its DNS TXT record is
// verified (…/domains/[domainId]/verify). A domain belongs to one customer.

type Context = { params: { id: string } | Promise<{ id: string }> };

async function handlePost(request: Request, context: Context) {
	const [refused, admin] = await admitLicenseIssuer();
	if (refused) return refused;
	const { id } = await context.params;
	if (!isPortalId(id)) return portalNotFound();
	const [bad, body] = await readJsonObject(request);
	if (bad) return bad;
	const customer = await prisma.portalCustomer.findUnique({ where: { id } });
	if (!customer) return portalNotFound();
	const result = await addSsoDomain(id, body.domain, admin.id);
	if (!result.ok) return portalError(result.error, result.status);
	await auditPortalAdmin(request, { action: "portal.sso.domain.add", targetType: "portal_customer", targetId: id, metadata: { slug: customer.slug, domain: result.domain.domain } });
	return portalJson({ data: result.domain }, 201);
}

export const POST = withResolvedParams(withAudit(handlePost));
