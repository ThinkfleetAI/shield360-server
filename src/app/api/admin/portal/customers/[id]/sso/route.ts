import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { withAudit } from "@/lib/audit/route";
import { admitLicenseIssuer } from "@/lib/licensing/issuer-access";
import { auditPortalAdmin } from "@/lib/portal/audit";
import { isPortalId, portalError, portalJson, portalNotFound, readJsonObject } from "@/lib/portal/http";
import { adminSsoView, parseSsoInput, saveSsoConfig } from "@/lib/portal/sso/config";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: customer portal SSO, super admin side. Platform administrators
// only (admitLicenseIssuer): an organisation owner, "*" included, gets a 403,
// and a portal session gets nothing.
//
// GET /api/admin/portal/customers/[id]/sso — settings, domains with their TXT
//     records, the URLs to give the identity provider. Never the OIDC client
//     secret (only whether one is set) or the certificates themselves.
// PUT /api/admin/portal/customers/[id]/sso
//     { protocol?, enabled?, enforced?, jitProvisioning?, breakGlassUserId?,
//       saml?: { metadataXml? | metadataUrl? | idpEntityId?, idpSsoUrl?, certificates?, emailAttribute?, nameAttribute? },
//       oidc?: { issuer?, clientId?, clientSecret?, scopes? } }
//     An empty or absent clientSecret keeps the stored one.

type Context = { params: { id: string } | Promise<{ id: string }> };

async function GETRoute(_request: Request, context: Context) {
	const [refused] = await admitLicenseIssuer();
	if (refused) return refused;
	const { id } = await context.params;
	if (!isPortalId(id)) return portalNotFound();
	const customer = await prisma.portalCustomer.findUnique({ where: { id } });
	if (!customer) return portalNotFound();
	const view = await adminSsoView(id).catch(() => null);
	if (!view) return portalError(getMessage().PORTAL_LOAD_FAILED, 500);
	return portalJson({ data: view });
}

async function handlePut(request: Request, context: Context) {
	const [refused, admin] = await admitLicenseIssuer();
	if (refused) return refused;
	const { id } = await context.params;
	if (!isPortalId(id)) return portalNotFound();
	const [bad, body] = await readJsonObject(request);
	if (bad) return bad;
	const [error, input] = parseSsoInput(body);
	if (error || !input) return portalError(error as string, 400);
	const customer = await prisma.portalCustomer.findUnique({ where: { id } });
	if (!customer) return portalNotFound();
	const saved = await saveSsoConfig(id, input, admin.id);
	if (!saved.ok) return portalError(saved.error, saved.status);
	const view = await adminSsoView(id);
	await auditPortalAdmin(request, {
		action: "portal.sso.update",
		targetType: "portal_customer",
		targetId: id,
		metadata: {
			slug: customer.slug,
			protocol: view.protocol,
			enabled: view.enabled,
			enforced: view.enforced,
			jitProvisioning: view.jitProvisioning,
			// Which settings changed, never their values: a client secret is not audited.
			fields: Object.keys(body).filter((key) => ["protocol", "enabled", "enforced", "jitProvisioning", "breakGlassUserId", "saml", "oidc"].includes(key)).join(","),
			clientSecretChanged: Boolean(input.oidcClientSecret),
		},
	});
	return portalJson({ data: view });
}

export const PUT = withResolvedParams(withAudit(handlePut));

// SHIELD: Next.js 15 — params arrive as a promise (lib/next/route-params.ts).
export const GET = withResolvedParams(GETRoute);
