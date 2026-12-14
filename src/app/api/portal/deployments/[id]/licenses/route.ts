import getMessage from "@/constants/messages";
import { admitPortal } from "@/lib/portal/access";
import { auditPortal } from "@/lib/portal/audit";
import { generateDeploymentLicense, listDeploymentLicenses, parseGenerateRequest } from "@/lib/portal/deployments";
import { isPortalId, portalError, portalJson, portalNotFound, readJsonObject } from "@/lib/portal/http";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: customer portal — licences for one registered install.
// GET  /api/portal/deployments/[id]/licenses — past licences (no licence strings).
// POST /api/portal/deployments/[id]/licenses { seats?, modules?, features? } —
//      a base licence bound to the install's deployment id, on the active
//      entitlement's terms; answers the licence string once.
//
// The licence string is never logged or audited: the record names its
// licence id, seats, modules and expiry.

type Context = { params: { id: string } | Promise<{ id: string }> };

async function GETRoute(request: Request, context: Context) {
	const [refused, principal] = await admitPortal(request);
	if (refused) return refused;
	const { id } = await context.params;
	if (!isPortalId(id)) return portalNotFound();
	const licenses = await listDeploymentLicenses(principal.customer.id, id).catch(() => undefined);
	if (licenses === undefined) return portalError(getMessage().PORTAL_LOAD_FAILED, 500);
	if (!licenses) return portalNotFound();
	return portalJson({ data: licenses });
}

async function POSTRoute(request: Request, context: Context) {
	const [refused, principal] = await admitPortal(request);
	if (refused) return refused;
	const m = getMessage();
	const { id } = await context.params;
	if (!isPortalId(id)) return portalNotFound();
	const [bad, body] = await readJsonObject(request);
	if (bad) return bad;
	const [error, requested] = parseGenerateRequest(body);
	if (error || !requested) return portalError(error as string, 400);

	const outcome = await generateDeploymentLicense(principal.customer, id, requested, principal.user.id);
	if (!outcome.ok) {
		switch (outcome.reason) {
			case "not_found":
				return portalNotFound();
			case "archived":
				return portalError(m.PORTAL_DEPLOYMENT_ARCHIVED, 409);
			case "no_entitlement":
				return portalError(m.PORTAL_ENTITLEMENT_INACTIVE, 403);
			case "limit_reached":
				return portalError(m.PORTAL_DEPLOYMENT_LIMIT, 409);
			case "nothing_granted":
				return portalError(m.PORTAL_LICENSE_NOTHING_GRANTED, 400);
			case "rate_limited":
				return portalError(m.PORTAL_RATE_LIMITED, 429);
			case "signing_unavailable":
				return portalError(m.PORTAL_LICENSE_SIGNING_UNAVAILABLE, 503);
			default:
				return portalError(m.PORTAL_LICENSE_FAILED, 500);
		}
	}
	await auditPortal(request, principal, {
		action: "license.issue",
		targetType: "issued_license",
		targetId: outcome.license.licenseId,
		metadata: {
			source: "customer_portal",
			deploymentId: outcome.license.deploymentId,
			seats: outcome.license.seats,
			modules: (outcome.license.modules || []).map((entry) => entry.id).join(","),
			expiresAt: outcome.license.expiresAt,
		},
	});
	return portalJson({ data: { license: outcome.license, token: outcome.token } }, 201);
}

// SHIELD: Next.js 15 — params arrive as a promise (lib/next/route-params.ts).
export const GET = withResolvedParams(GETRoute);

// SHIELD: Next.js 15 — params arrive as a promise (lib/next/route-params.ts).
export const POST = withResolvedParams(POSTRoute);
