import { withRouteAccess } from "@/lib/access/route-access";
import { getCurrentUser } from "@/lib/session";
import { getCurrentOrganisation } from "@/lib/organisation";

export const dynamic = "force-dynamic";

// SHIELD: MSP partner — cross-org security posture roll-up.
//
// GET /api/partner/security-rollup

async function GETHandler() {
	const user = await getCurrentUser();
	if (!user) return Response.json({ err: "Unauthorized" }, { status: 401 });

	const org = await getCurrentOrganisation();
	if (!org) return Response.json({ err: "No organization" }, { status: 400 });

	const { getPartnerSecurityRollup } = await import("@/ee/lib/partner/clients");
	const rollup = await getPartnerSecurityRollup(org.id, user.id);
	return Response.json(rollup);
}

export const GET = withRouteAccess("partner.dashboard.read", GETHandler, { organisationWide: true });
