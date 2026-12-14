import { withRouteAccess } from "@/lib/access/route-access";
import { getCurrentUser } from "@/lib/session";
import { getCurrentOrganisation } from "@/lib/organisation";

export const dynamic = "force-dynamic";

// SHIELD: MSP partner — aggregate metrics across client organisations.
//
// GET /api/partner/rollup

async function GETHandler() {
	const user = await getCurrentUser();
	if (!user) return Response.json({ err: "Unauthorized" }, { status: 401 });

	const org = await getCurrentOrganisation();
	if (!org) return Response.json({ err: "No organization" }, { status: 400 });

	const { getPartnerRollup } = await import("@/ee/lib/partner/clients");
	const rollup = await getPartnerRollup(org.id, user.id);
	return Response.json(rollup);
}

export const GET = withRouteAccess("partner.view", GETHandler, { organisationWide: true });
