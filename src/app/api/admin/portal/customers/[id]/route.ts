import getMessage from "@/constants/messages";
import { withAudit } from "@/lib/audit/route";
import { admitLicenseIssuer } from "@/lib/licensing/issuer-access";
import { auditPortalAdmin } from "@/lib/portal/audit";
import { getCustomerDetail, parseCustomerInput, updateCustomer } from "@/lib/portal/customers";
import { isPortalId, portalError, portalJson, portalNotFound, readJsonObject } from "@/lib/portal/http";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: customer portal, super admin side.
// GET   /api/admin/portal/customers/[id] — the customer with its entitlement
//       history, people, deployments and licences (no licence strings).
// PATCH /api/admin/portal/customers/[id] { name?, notes?, status? } —
//       suspending signs all its people out.

type Context = { params: { id: string } | Promise<{ id: string }> };

async function GETRoute(_request: Request, context: Context) {
	const [refused] = await admitLicenseIssuer();
	if (refused) return refused;
	const { id } = await context.params;
	if (!isPortalId(id)) return portalNotFound();
	const detail = await getCustomerDetail(id).catch(() => undefined);
	if (detail === undefined) return portalError(getMessage().PORTAL_LOAD_FAILED, 500);
	if (!detail) return portalNotFound();
	return portalJson({ data: detail });
}

async function handlePatch(request: Request, context: Context) {
	const [refused] = await admitLicenseIssuer();
	if (refused) return refused;
	const { id } = await context.params;
	if (!isPortalId(id)) return portalNotFound();
	const [bad, body] = await readJsonObject(request);
	if (bad) return bad;
	const [error, input] = parseCustomerInput(body, false);
	if (error || !input) return portalError(error as string, 400);
	const customer = await updateCustomer(id, input);
	if (!customer) return portalNotFound();
	await auditPortalAdmin(request, {
		action: input.status === "suspended" ? "portal.customer.suspend" : "portal.customer.update",
		targetType: "portal_customer",
		targetId: customer.id,
		metadata: { slug: customer.slug, status: customer.status, fields: Object.keys(input).join(",") },
	});
	return portalJson({ data: customer });
}

export const PATCH = withResolvedParams(withAudit(handlePatch));

// SHIELD: Next.js 15 — params arrive as a promise (lib/next/route-params.ts).
export const GET = withResolvedParams(GETRoute);
