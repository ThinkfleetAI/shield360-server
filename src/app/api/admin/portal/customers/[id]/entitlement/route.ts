import { withAudit } from "@/lib/audit/route";
import { admitLicenseIssuer } from "@/lib/licensing/issuer-access";
import { auditPortalAdmin } from "@/lib/portal/audit";
import { replaceEntitlement } from "@/lib/portal/customers";
import { parseEntitlementInput } from "@/lib/portal/entitlement";
import { isPortalId, portalError, portalJson, portalNotFound, readJsonObject } from "@/lib/portal/http";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: customer portal, super admin side — POST
// /api/admin/portal/customers/[id]/entitlement { modules, seats, startsAt?,
// endsAt, maxDeployments, maxCollectors?, features?, registryAccess? }: sets the customer's
// entitlement. The previous one is superseded and kept as history.

type Context = { params: { id: string } | Promise<{ id: string }> };

async function handlePost(request: Request, context: Context) {
	const [refused, admin] = await admitLicenseIssuer();
	if (refused) return refused;
	const { id } = await context.params;
	if (!isPortalId(id)) return portalNotFound();
	const [bad, body] = await readJsonObject(request);
	if (bad) return bad;
	const [error, input] = parseEntitlementInput(body);
	if (error || !input) return portalError(error as string, 400);
	const entitlement = await replaceEntitlement(id, input, admin.id);
	if (!entitlement) return portalNotFound();
	await auditPortalAdmin(request, {
		action: "portal.entitlement.set",
		targetType: "portal_customer",
		targetId: id,
		metadata: {
			entitlementId: entitlement.id,
			modules: entitlement.modules.map((entry) => entry.id).join(","),
			seats: entitlement.seats,
			endsAt: entitlement.endsAt,
			maxDeployments: entitlement.maxDeployments,
			maxCollectors: entitlement.maxCollectors,
			registryAccess: entitlement.registryAccess,
			trial: entitlement.trial,
		},
	});
	return portalJson({ data: entitlement }, 201);
}

export const POST = withResolvedParams(withAudit(handlePost));
