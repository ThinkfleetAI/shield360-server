import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { NO_STORE, placeCaller, retentionError, updateEnvironmentRaspRetention } from "@/lib/platform/retention/routes";
import { parseJsonBody } from "@/utils/request-json";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: runtime protection retention — one environment keeping RASP rows
// for less time than its organisation ({ events, components, snippets }, null
// follows it). The environment must be in the caller's organisation; a longer
// period is refused; shortening needs `confirm: true`.

async function PUTHandler(request: Request, context: { params: { id: string } }) {
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody(request, getMessage().MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	try {
		const { principal, organisationId } = await placeCaller(request);
		return Response.json({ data: await updateEnvironmentRaspRetention(principal, organisationId, context?.params?.id, parsed.data) }, { headers: NO_STORE });
	} catch (err) {
		return retentionError(err);
	}
}

export const PUT = withResolvedParams(withRouteAccess("data_retention.manage", PUTHandler, { organisationWide: true }));
