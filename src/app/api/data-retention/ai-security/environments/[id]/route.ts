import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { NO_STORE, placeCaller, retentionError } from "@/lib/platform/retention/routes";
import { updateEnvironmentAiSecurityRetention } from "@/lib/platform/retention/ai-security-retention-routes";
import { parseJsonBody } from "@/utils/request-json";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: data retention — PUT /api/data-retention/ai-security/environments/{id}
// { days } (or { days: null } to follow the organisation): one environment
// keeping AI security findings for less than its organisation. Longer is
// refused; the environment must be in the caller's organisation. Audited.

async function PUTHandler(request: Request, context: { params: { id: string } }) {
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody(request, getMessage().MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	try {
		const { principal, organisationId } = await placeCaller(request);
		return Response.json({ data: await updateEnvironmentAiSecurityRetention(principal, organisationId, context?.params?.id, parsed.data) }, { headers: NO_STORE });
	} catch (err) {
		return retentionError(err);
	}
}

export const PUT = withResolvedParams(withRouteAccess("data_retention.manage", PUTHandler, { organisationWide: true }));
