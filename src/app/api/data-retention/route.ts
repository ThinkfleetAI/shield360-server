import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { NO_STORE, placeCaller, retentionError, retentionView, updateOrganisationRetention } from "@/lib/platform/retention/routes";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: data retention — the organisation's setting and its environments.
// See lib/platform/retention/routes.ts. Both handlers check the organisation
// role alone: a project role neither widens nor narrows them.

async function GETHandler(request: Request) {
	try {
		const { principal, organisationId } = await placeCaller(request);
		return Response.json({ data: await retentionView(principal, organisationId) }, { headers: NO_STORE });
	} catch (err) {
		return retentionError(err);
	}
}

async function PUTHandler(request: Request) {
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody(request, getMessage().MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	try {
		const { principal, organisationId } = await placeCaller(request);
		return Response.json({ data: await updateOrganisationRetention(principal, organisationId, parsed.data, request) }, { headers: NO_STORE });
	} catch (err) {
		return retentionError(err);
	}
}

export const GET = withRouteAccess("organisation.read", GETHandler, { organisationWide: true });
export const PUT = withRouteAccess("data_retention.manage", PUTHandler, { organisationWide: true });
