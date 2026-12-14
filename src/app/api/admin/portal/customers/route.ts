import getMessage from "@/constants/messages";
import { withAudit } from "@/lib/audit/route";
import { admitLicenseIssuer } from "@/lib/licensing/issuer-access";
import { auditPortalAdmin } from "@/lib/portal/audit";
import { createCustomer, listCustomers, parseCustomerInput } from "@/lib/portal/customers";
import { portalError, portalJson, readJsonObject } from "@/lib/portal/http";

export const dynamic = "force-dynamic";

// SHIELD: customer portal, super admin side (Settings → Super admin →
// Portal customers).
// GET  /api/admin/portal/customers
// POST /api/admin/portal/customers { name, slug, notes? }
// Cloud edition, platform administrators only (the licence issuer's gate,
// lib/licensing/issuer-access.ts): an organisation owner gets a 403.

export async function GET() {
	const [refused] = await admitLicenseIssuer();
	if (refused) return refused;
	try {
		return portalJson({ data: await listCustomers() });
	} catch {
		return portalError(getMessage().PORTAL_LOAD_FAILED, 500);
	}
}

async function handlePost(request: Request) {
	const [refused, admin] = await admitLicenseIssuer();
	if (refused) return refused;
	const m = getMessage();
	const [bad, body] = await readJsonObject(request);
	if (bad) return bad;
	const [error, input] = parseCustomerInput(body, true);
	if (error || !input) return portalError(error as string, 400);
	const outcome = await createCustomer(input, admin.id);
	if (!outcome.ok) return portalError(m.PORTAL_ADMIN_SLUG_TAKEN, 409);
	await auditPortalAdmin(request, { action: "portal.customer.create", targetType: "portal_customer", targetId: outcome.customer.id, metadata: { slug: outcome.customer.slug, name: outcome.customer.name } });
	return portalJson({ data: outcome.customer }, 201);
}

export const POST = withAudit(handlePost);
