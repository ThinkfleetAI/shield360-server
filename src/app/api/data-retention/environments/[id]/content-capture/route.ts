import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { updateEnvironmentCapture } from "@/lib/platform/capture/routes";
import { NO_STORE, placeCaller, retentionError } from "@/lib/platform/retention/routes";
import { parseJsonBody } from "@/utils/request-json";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: content capture — one environment capturing less than its
// organisation ({ override: { mode, samplePercent, bodyBytes, storeCredentials,
// credentialDays }, confirm? }; null follows it). The environment must be in
// the caller's organisation; anything that captures or keeps more than the
// organisation is refused.

async function PUTHandler(request: Request, context: { params: { id: string } }) {
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody(request, getMessage().MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	try {
		const { principal, organisationId } = await placeCaller(request);
		return Response.json({ data: await updateEnvironmentCapture(principal, organisationId, context?.params?.id, parsed.data) }, { headers: NO_STORE });
	} catch (err) {
		return retentionError(err);
	}
}

export const PUT = withResolvedParams(withRouteAccess("data_retention.manage", PUTHandler, { organisationWide: true }));
