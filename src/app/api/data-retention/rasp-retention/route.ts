import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { NO_STORE, placeCaller, retentionError, updateOrganisationRaspRetention } from "@/lib/platform/retention/routes";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: runtime protection retention — how long the organisation's RASP
// tables keep exploit attempts, reported packages and matched-input snippets
// ({ events, components, snippets }: days, or null for the default).
// Shortening needs `confirm: true` (409 with what it removes first). See
// lib/platform/retention/routes.ts. Checks the organisation role alone.

async function PUTHandler(request: Request) {
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody(request, getMessage().MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	try {
		const { principal, organisationId } = await placeCaller(request);
		return Response.json({ data: await updateOrganisationRaspRetention(principal, organisationId, parsed.data) }, { headers: NO_STORE });
	} catch (err) {
		return retentionError(err);
	}
}

export const PUT = withRouteAccess("data_retention.manage", PUTHandler, { organisationWide: true });
