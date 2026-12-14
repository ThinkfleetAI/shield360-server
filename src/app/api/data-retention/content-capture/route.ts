import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { updateOrganisationCapture } from "@/lib/platform/capture/routes";
import { NO_STORE, placeCaller, retentionError } from "@/lib/platform/retention/routes";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: content capture — PUT /api/data-retention/content-capture
// { settings: { mode, samplePercent, bodyBytes, storeCredentials, credentialDays }, confirm? }:
// whether Shield360 Edge's request and response contents are kept, and
// whether the credentials in them go to the credential store. Off by default.
// Capturing more needs `confirm: true`; keeping credentials needs the
// owner-level permission. Audited. See lib/platform/capture/routes.ts.

async function PUTHandler(request: Request) {
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody(request, getMessage().MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	try {
		const { principal, organisationId } = await placeCaller(request);
		return Response.json({ data: await updateOrganisationCapture(principal, organisationId, parsed.data) }, { headers: NO_STORE });
	} catch (err) {
		return retentionError(err);
	}
}

export const PUT = withRouteAccess("data_retention.manage", PUTHandler, { organisationWide: true });
