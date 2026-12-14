import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { NO_STORE, placeCaller, retentionError, updateEnvironmentRetention } from "@/lib/platform/retention/routes";
import { parseJsonBody } from "@/utils/request-json";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: data retention — one environment storing less than its
// organisation. The environment must be in the caller's organisation; a
// value that would store more than the organisation is refused.

async function PUTHandler(request: Request, context: { params: { id: string } }) {
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody(request, getMessage().MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	try {
		const { principal, organisationId } = await placeCaller(request);
		const data = await updateEnvironmentRetention(principal, organisationId, context?.params?.id, parsed.data);
		return Response.json({ data }, { headers: NO_STORE });
	} catch (err) {
		return retentionError(err);
	}
}

export const PUT = withResolvedParams(withRouteAccess("data_retention.manage", PUTHandler, { organisationWide: true }));
