import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { NO_STORE, placeCaller, retentionError } from "@/lib/platform/retention/routes";
import { updateOrganisationAiSecurityRetention } from "@/lib/platform/retention/ai-security-retention-routes";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: data retention — PUT /api/data-retention/ai-security { days }:
// how long the organisation keeps AI app security findings (30, 90, 180,
// 400 or 2557 days; null for the default, 400). New findings carry the new
// period; a shorter one also purges older findings. Audited.

async function PUTHandler(request: Request) {
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody(request, getMessage().MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	try {
		const { principal, organisationId } = await placeCaller(request);
		return Response.json({ data: await updateOrganisationAiSecurityRetention(principal, organisationId, parsed.data) }, { headers: NO_STORE });
	} catch (err) {
		return retentionError(err);
	}
}

export const PUT = withRouteAccess("data_retention.manage", PUTHandler, { organisationWide: true });
